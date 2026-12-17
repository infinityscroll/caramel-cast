// SPDX-License-Identifier: Apache-2.0
#import "Pinned.h"
#include "Pins.h"
#if defined(WITH_VOICE) || defined(WITH_DIGITS)
#import <CommonCrypto/CommonDigest.h>
#include <cstring>
#import <JavaScriptCore/JavaScriptCore.h>
#include <stdexcept>
#include <string>

namespace {
struct Pin {
    const char *document;
    const char *action;
    bool digits;
};
// Never learn trusted hashes from a supplied PDF or from its metadata.
constexpr Pin allowed[] = {
#ifdef WITH_VOICE
    {VOICE_FILE_SHA,VOICE_ACTION_SHA,false},
#endif
#ifdef WITH_DIGITS
    {DIGITS_FILE_SHA,DIGITS_ACTION_SHA,true},
#endif
};
std::string digest(NSData *data) {
    unsigned char bytes[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(data.bytes,CC_LONG(data.length),bytes);
    std::string hash;
    for (auto b : bytes) {
        hash+="0123456789abcdef"[b>>4];
        hash+="0123456789abcdef"[b&15];
    }
    return hash;
}

using Dict=CGPDFDictionaryRef;
void check(bool ok) {
    if (!ok) throw std::runtime_error("Use the original, unmodified speech PDF.");
}
Dict child(Dict d,const char *key) {
    Dict v=nullptr;
    check(d && CGPDFDictionaryGetDictionary(d,key,&v));
    return v;
}
NSString *value(Dict d,const char *key) {
    CGPDFStringRef s;
    check(CGPDFDictionaryGetString(d,key,&s));
    return CFBridgingRelease(CGPDFStringCopyTextString(s));
}
CGRect bounds(Dict d) {
    CGPDFArrayRef rect=nullptr;
    check(CGPDFDictionaryGetArray(d,"Rect",&rect) && CGPDFArrayGetCount(rect)==4);
    CGFloat p[4]{};
    for (int i=0;i<4;++i) check(CGPDFArrayGetNumber(rect,i,&p[i]));
    return CGRectMake(p[0],p[1],p[2]-p[0],p[3]-p[1]);
}
} // namespace

@implementation Pinned {
    NSString *_action;
}
+ (instancetype)fromPage:(CGPDFDocumentRef)pdf bytes:(NSData *)bytes {
    if (bytes.length>8*1024*1024) return nil;
    const auto hash=digest(bytes);
    const Pin *p=nullptr;
    for (const auto &entry : allowed) if (hash==entry.document) p=&entry;
    if (!p) return nil;
    check(pdf && CGPDFDocumentGetNumberOfPages(pdf)==1);
    auto page=CGPDFDocumentGetPage(pdf,1);
    CGPDFArrayRef fields=nullptr;
    check(page && CGPDFDictionaryGetArray(CGPDFPageGetDictionary(page),"Annots",&fields));
    Dict input=nullptr, button=nullptr, result=nullptr;
    for (size_t i=0;i<CGPDFArrayGetCount(fields);++i) {
        Dict d;
        check(CGPDFArrayGetDictionary(fields,i,&d));
        const char *subtype=nullptr;
        if (!CGPDFDictionaryGetName(d,"Subtype",&subtype) || strcmp(subtype,"Widget")) continue;
        auto name=value(d,"T");
        if ([name isEqualToString:p->digits?@"digits":@"line"]) input=d;
        if ([name isEqualToString:@"run"]) button=d;
        if ([name isEqualToString:@"result"]) result=d;
    }
    check(input && button && result);
    auto up=child(child(button,"AA"),"U");
    const char *type=nullptr;
    CGPDFStreamRef stream=nullptr;
    check(CGPDFDictionaryGetName(up,"S",&type) && !strcmp(type,"JavaScript")
          && CGPDFDictionaryGetStream(up,"JS",&stream));
    NSData *script=CFBridgingRelease(CGPDFStreamCopyData(stream,nullptr));
    check(script.length>0 && script.length<=12*1024*1024 && digest(script)==p->action);
    CGPDFInteger limit=0;
    check(CGPDFDictionaryGetInteger(input,"MaxLen",&limit) && limit>0 && limit<=600);
    auto obj=[Pinned new];
    obj->_digits=p->digits;
    obj->_rate=p->digits?48000:24000;
    obj->_script=value(input,"V");
    obj->_ready=value(result,"V");
    obj->_lineRect=bounds(input);
    obj->_runRect=bounds(button);
    obj->_resultRect=bounds(result);
    obj->_limit=limit;
    obj->_action=[[NSString alloc] initWithData:script encoding:NSUTF8StringEncoding];
    check(obj->_action);
    return obj;
}
- (NSData *)pcm:(NSString *)line tempo:(double)tempo pitch:(NSInteger)pitch result:(NSString **)status {
    if (!(tempo>=.75 && tempo<=1.30 && pitch>=-4 && pitch<=4)) {
        *status=@"Invalid pitch or speed.";
        return nil;
    }
    if (!line.length || line.length>_limit) {
        *status=@"Type a line within the field limit.";
        return nil;
    }
    // A fresh engine sees primitive strings and plain JS objects only. No
    // browser, PDF viewer, file, network, timer or native method is exposed.
    JSContext *context=[JSContext new];
    context[@"inputString"]=line;
    context[@"tempoValue"]=@(tempo).stringValue;
    context[@"pitchValue"]=@(pitch).stringValue;
    [context evaluateScript:
        @"var fields=Object.create(null);"
        @"function getField(k){return fields[k]||(fields[k]={value:'',valueAsString:''});}"
        @"fields.tempo={value:tempoValue,valueAsString:tempoValue};"
        @"fields.pitch={value:pitchValue,valueAsString:pitchValue};"
        @"fields.line=fields.digits={value:inputString,valueAsString:inputString};"];
    if (!context.exception) [context evaluateScript:_action];
    if (context.exception) {
        *status=@"The embedded speech engine failed.";
        return nil;
    }
    JSValue *fields=context[@"fields"];
    NSString *result=[fields[@"result"][@"value"] toString];
    NSString *base64=[fields[@"pcm"][@"value"] toString];
    *status=result.length<512?result:@"Could not read the status.";
    if (!base64.length || base64.length>3000000) return nil;
    NSData *pcm=[[NSData alloc] initWithBase64EncodedString:base64 options:0];
    if (pcm.length%2 || pcm.length<2 || pcm.length>2*_rate*45) return nil;
    return pcm;
}
@end
#else
// The Ada-only build neither links JavaScriptCore nor accepts active PDFs.
@implementation Pinned
+ (instancetype)fromPage:(CGPDFDocumentRef)pdf bytes:(NSData *)bytes { return nil; }
- (NSData *)pcm:(NSString *)line tempo:(double)tempo pitch:(NSInteger)pitch result:(NSString **)status {
    return nil;
}
@end
#endif
