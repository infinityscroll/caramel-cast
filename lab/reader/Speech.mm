// SPDX-License-Identifier: Apache-2.0
#import "Speech.h"
#import <AVFoundation/AVFoundation.h>
#import <CommonCrypto/CommonDigest.h>
#include <cstring>
#include <algorithm>
#include <atomic>
#include <cmath>

namespace {
using Audio=std::vector<float>;

// Keep the 16-bit mono WAV in memory. The PDF has no control over file I/O.
NSMutableData *wavBuffer(uint32_t bytes, uint32_t rate) {
    const uint32_t head[]={0x46464952,36+bytes,0x45564157,0x20746d66,16,0x10001,
                           rate,rate*2,0x100002,0x61746164,bytes};
    NSMutableData *result=[NSMutableData dataWithLength:44+bytes];
    std::memcpy(result.mutableBytes,head,44);
    return result;
}
NSData *wave(const Audio &audio, uint32_t rate) {
    if (audio.empty() || rate<8000 || rate>96000 || audio.size()>rate*90) return nil;
    float peak=0;
    for (float x : audio) {
        if (!std::isfinite(x)) return nil;
        peak=std::max(peak,std::abs(x));
    }
    if (peak < .0001f) return nil;
    const float gain = std::min(12.f,.92f/peak);
    NSMutableData *result=wavBuffer(uint32_t(audio.size()*2),rate);
    auto pcm=static_cast<int16_t *>(result.mutableBytes)+22;
    for (float x : audio) *pcm++=int16_t(std::lround(x*gain*32767.f));
    return result;
}

// Only the original, public BF16 checkpoint is supported. Never derive a
// path or a model choice from the PDF or run an external program.
void verify(NSURL *dir) {
    struct Asset { NSString *name; NSUInteger size; const char *sha; };
    static const Asset files[]={
        {@"config.json",4171,"8e1d5c0363d9cc824d7ac4030c7e67234c4a518566d9ad15b9275b634d2b937e"},
        {@"tokenizer.json",3676772,"f8984687e4a92a3503d521396d454b7d68e9fdaab2a0288eb3536c7c1aa4bc20"},
        {@"voices.safetensors",1789343,"d7d9b56e15e1a2be6a4200cfae415a86f3c91ef6122a85a1a35ff747dd6f76f1"},
        {@"vocoder.safetensors",182957428,"ca9f684d651c06ce388a091300afac81675102c10a11b39f4454adc721fe1e73"},
        {@"model.safetensors",2201743416,"8b450164f911c252e4bf3c6814acc4baf7c1c77d9c991fa0c129da07a87ff08a"},
    };
    for (const auto &f : files) @autoreleasepool {
        NSURL *url=[dir URLByAppendingPathComponent:f.name];
        NSNumber *size=nil;
        if (!url.fileURL || ![url getResourceValue:&size forKey:NSURLFileSizeKey error:nil] ||
            size.unsignedIntegerValue!=f.size)
            throw std::runtime_error("Choose the folder containing the five original BF16 model files.");
        NSData *raw=[NSData dataWithContentsOfURL:url options:NSDataReadingMappedAlways error:nil];
        unsigned char hash[CC_SHA256_DIGEST_LENGTH];
        if (raw.length!=f.size || !CC_SHA256(raw.bytes,CC_LONG(raw.length),hash))
            throw std::runtime_error("Unable to read the full model files.");
        std::string hex;
        for (auto b : hash) {
            hex+="0123456789abcdef"[b>>4];
            hex+="0123456789abcdef"[b&15];
        }
        if (hex!=f.sha) throw std::runtime_error("Caramel-2 model checksum mismatch.");
    }
}
} // namespace

@implementation Speech {
    AVSpeechSynthesizer *_synth;
    dispatch_queue_t _queue;
    std::atomic_uint64_t _job;
    std::unique_ptr<caramel::Model> _model;
    NSURL *_loaded;
}
- (instancetype)init {
    self=[super init];
    if (self) {
        _job=0;
        _queue=dispatch_queue_create("cast.local.voice",DISPATCH_QUEUE_SERIAL);
    }
    return self;
}
+ (NSData *)wrapPCM:(NSData *)pcm rate:(uint32_t)rate {
    // Only the PCM payload reaches the system decoder, never a PDF object,
    // untrusted container metadata or an editable WAV trailer.
    if (!pcm.length || pcm.length%2 || pcm.length>2*rate*45) return nil;
    auto result=wavBuffer(uint32_t(pcm.length),rate);
    std::memcpy(static_cast<uint8_t *>(result.mutableBytes)+44,pcm.bytes,pcm.length);
    return result;
}
- (void)cancel {
    ++_job;
    [_synth stopSpeakingAtBoundary:AVSpeechBoundaryImmediate];
    _synth=nil;
}
- (void)render:(NSString *)line card:(Card)voice weights:(NSURL *)weights
        action:(Pinned *)action tempo:(double)tempo pitch:(NSInteger)pitch done:(Completion)done {
    [self cancel];
    const auto token=_job.load();
    if (action) {
        dispatch_async(_queue,^{ @autoreleasepool {
            if (self->_job!=token) return;
            NSString *report=nil;
            NSData *pcm=[action pcm:line tempo:tempo pitch:pitch result:&report];
            auto result=[Speech wrapPCM:pcm rate:action.rate];
            dispatch_async(dispatch_get_main_queue(),^{
                if (self->_job==token) done(result,report);
            });
        }});
        return;
    }
    if (weights) {
        dispatch_async(_queue,^{ @autoreleasepool {
            NSData *result=nil;
            NSString *error=nil;
            try {
                if (self->_job!=token) return;
                if (![self->_loaded isEqual:weights]) {
                    verify(weights);
                    if (self->_job!=token) return;
                    self->_model.reset();
                    self->_loaded=nil;
                    self->_model=std::make_unique<caramel::Model>(weights.fileSystemRepresentation);
                    self->_loaded=weights;
                }
                if (self->_job!=token) return;
                caramel::Options opts;
                opts.card=voice;
                opts.seed=123;
                opts.steps=10;
                opts.max_patches=250;
                Audio audio;
                bool ok=self->_model->speak(line.UTF8String,opts,[&](const float *p,size_t n) {
                    audio.insert(audio.end(),p,p+n);
                    return self->_job==token;
                });
                if (ok) result=wave(audio,caramel::sample_rate);
                else error=@"Try a shorter line.";
            } catch (const std::exception &e) {
                error=[NSString stringWithUTF8String:e.what()];
            }
            dispatch_async(dispatch_get_main_queue(),^{
                if (self->_job==token) done(result,error);
            });
        }});
        return;
    }
    AVSpeechSynthesisVoice *v=[AVSpeechSynthesisVoice voiceWithIdentifier:@"com.apple.voice.compact.en-US.Samantha"];
    if (!v) {
        done(nil,@"The installed Samantha voice is unavailable. Select Caramel-2.");
        return;
    }
    _synth=[AVSpeechSynthesizer new];
    auto utterance=[AVSpeechUtterance speechUtteranceWithString:line];
    utterance.voice=v;
    auto frames=std::make_shared<Audio>();
    __block uint32_t rate=0;
    __block bool ended=false;
    [_synth writeUtterance:utterance toBufferCallback:^(AVAudioBuffer *buffer) {
        if (self->_job!=token || ended) return;
        auto pcm=(AVAudioPCMBuffer *)buffer;
        auto n=pcm.frameLength;
        if (n && pcm.format.channelCount==1 && pcm.floatChannelData) {
            rate=uint32_t(pcm.format.sampleRate);
            auto p=pcm.floatChannelData[0];
            frames->insert(frames->end(),p,p+n);
            if (frames->size()<=90*rate) return;
        }
        ended=true;
        auto data=n?nil:wave(*frames,rate);
        dispatch_async(dispatch_get_main_queue(),^{
            if (self->_job!=token) return;
            self->_synth=nil;
            done(data,data?nil:@"No audio from the local Mac voice. Try a shorter line.");
        });
    }];
}
@end
