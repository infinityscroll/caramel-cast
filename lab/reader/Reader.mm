// SPDX-License-Identifier: Apache-2.0
#import "Speech.h"
#import <AVFoundation/AVFoundation.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <stdexcept>

namespace {
NSColor *rust() { return [NSColor colorWithSRGBRed:.70 green:.23 blue:.08 alpha:1]; }
NSTextField *label(NSRect rect) {
    NSTextField *l=[NSTextField labelWithString:@""];
    l.frame=rect;
    l.font=[NSFont systemFontOfSize:12];
    l.textColor=NSColor.secondaryLabelColor;
    return l;
}
void menu(id target) {
    NSMenu *bar=[NSMenu new];
    auto group=^(NSString *title) {
        NSMenu *part=[[NSMenu alloc] initWithTitle:title];
        [bar addItemWithTitle:title action:nil keyEquivalent:@""].submenu=part;
        return part;
    };
    auto app=group(@"Caramel Reader");
    [app addItemWithTitle:@"Quit Caramel Reader" action:@selector(terminate:) keyEquivalent:@"q"];
    auto file=group(@"File");
    [file addItemWithTitle:@"Open Script…" action:@selector(open:) keyEquivalent:@"o"].target=target;
    [file addItemWithTitle:@"Close" action:@selector(performClose:) keyEquivalent:@"w"];
    auto edit=group(@"Edit");
    [edit addItemWithTitle:@"Undo" action:@selector(undo:) keyEquivalent:@"z"];
    [edit addItemWithTitle:@"Redo" action:@selector(redo:) keyEquivalent:@"Z"];
    [edit addItem:[NSMenuItem separatorItem]];
    [edit addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
    [edit addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
    [edit addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
    [edit addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
    NSApp.mainMenu=bar;
}
} // namespace

@interface SpeakButton : NSButton
@property(nonatomic) BOOL printed;
@end

@implementation SpeakButton
- (void)drawRect:(NSRect)rect {
    // Voice.pdf already paints the button. Leave its artwork visible.
    if (self.printed && [self.title isEqualToString:@"Speak"]) return;
    NSRect r=self.printed?self.bounds:NSInsetRect(self.bounds,2,2);
    auto color=self.enabled?rust():NSColor.systemGrayColor;
    [(self.highlighted ? [color shadowWithLevel:.18] : color) setFill];
    CGFloat radius=self.printed?10:16;
    [[NSBezierPath bezierPathWithRoundedRect:r xRadius:radius yRadius:radius] fill];
    auto attrs=@{NSFontAttributeName:[NSFont systemFontOfSize:14 weight:NSFontWeightSemibold],
                 NSForegroundColorAttributeName:NSColor.whiteColor};
    NSSize size=[self.title sizeWithAttributes:attrs];
    CGFloat x=(NSWidth(r)-size.width-18)/2+2, y=NSMidY(r);
    [self.title drawAtPoint:NSMakePoint(x+18,y-size.height/2) withAttributes:attrs];
    [NSColor.whiteColor setFill];
    if ([self.title isEqualToString:@"Stop"]) {
        [[NSBezierPath bezierPathWithRoundedRect:NSMakeRect(x,y-5,10,10) xRadius:2 yRadius:2] fill];
    } else {
        auto path=[NSBezierPath bezierPath];
        [path moveToPoint:NSMakePoint(x,y-6)];
        [path lineToPoint:NSMakePoint(x+10,y)];
        [path lineToPoint:NSMakePoint(x,y+6)];
        [path closePath];
        [path fill];
    }
}
@end

@interface Reader : NSObject <NSApplicationDelegate, NSTextViewDelegate, AVAudioPlayerDelegate> {
    NSWindow *_window;
    CastPage *_page;
    NSTextField *_status,*_counter;
    SpeakButton *_speak,*_saved;
    BOOL _playingTake;
    NSButton *_open;
    NSPopUpButton *_voice,*_tempo,*_pitch;
    NSTextField *_result;
    NSURL *_weights;
    Speech *_speech;
    AVAudioPlayer *_player;
    BOOL _busy, _failedOpen;
#ifdef OFFSCREEN
    NSData *_captured;
#endif
}
@end

@implementation Reader
- (void)status:(NSString *)line {
    _status.stringValue=line;
    _status.toolTip=line;
}
- (void)controls {
    auto n=_page->editor.string.length;
    _counter.stringValue=[NSString stringWithFormat:@"%lu / %ld",n,(long)_page->maxLength];
    _counter.textColor=n>NSUInteger(_page->maxLength)?rust():NSColor.secondaryLabelColor;
    _open.enabled=_voice.enabled=_tempo.enabled=_pitch.enabled=!_busy;
    _speak.enabled=!_playingTake;
    _speak.title=_busy && !_playingTake?@"Stop":@"Speak";
    _saved.title=_playingTake?@"Stop":@"Play saved take";
    _saved.enabled=!_busy || _playingTake;
    _speak.needsDisplay=_saved.needsDisplay=YES;
}
- (void)voiceChanged:(id)sender {
    if (sender && _voice.selectedItem.representedObject) {
        NSString *resource=_voice.selectedItem.representedObject;
        [_voice selectItemAtIndex:0];
        [self load:[NSBundle.mainBundle URLForResource:resource withExtension:@"pdf"]];
        return;
    }
    if (_page->action) {
        _result.stringValue=_page->action.digits?@"Enter one to six digits, then press Speak.":_page->action.ready;
        [self status:_page->action.digits?@"Caramel-2 output layer  /  Six digits maximum  /  48 kHz":
              @"Verified PDF voice  /  Runs on this Mac  /  24 kHz"];
        return;
    }
    if (_voice.indexOfSelectedItem==1) [self status:_weights?@"Caramel-2  /  Using the attached voice.":@"Press Speak to choose your local Original model folder."];
    else [self status:@"Mac voice  /  Runs offline. Press ⌘ Return to speak."];
}
- (void)textDidChange:(NSNotification *)note {
    if (!_busy) [self voiceChanged:nil];
    [self controls];
}
- (void)stop {
    [_speech cancel];
    [_player stop];
    _player=nil;
    _playingTake=NO;
    _busy=NO;
    [self controls];
}
- (BOOL)load:(NSURL *)url {
    try {
        CGFloat height=NSApp.mainWindow.screen.visibleFrame.size.height;
        if (height<300) height=NSScreen.mainScreen.visibleFrame.size.height;
        auto page=[[CastPage alloc] initWithURL:url maxHeight:std::max(430.,height-160)];
        if (_page) [self stop];
        _page=page;
        _page->editor.delegate=self;
        if (!_speech) _speech=[Speech new];
        CGFloat width=NSWidth(page.frame);
        auto content=[[NSView alloc] initWithFrame:NSMakeRect(0,0,width,NSHeight(page.frame)+88)];
        content.wantsLayer=YES;
        content.layer.backgroundColor=NSColor.windowBackgroundColor.CGColor;
        [page setFrameOrigin:NSMakePoint(0,88)];
        [content addSubview:page];
        _open=[NSButton buttonWithTitle:@"Open PDF…" target:self action:@selector(open:)];
        _open.frame=NSMakeRect(22,42,114,35);
        _open.controlSize=NSControlSizeLarge;
        [content addSubview:_open];
        _voice=[[NSPopUpButton alloc] initWithFrame:NSMakeRect(145,42,MIN(230,width-310),35) pullsDown:NO];
        _voice.controlSize=NSControlSizeLarge;
        if (page->action) {
            [_voice addItemWithTitle:page->action.digits?@"Digits.pdf":@"Voice.pdf"];
        } else {
            [_voice addItemWithTitle:@"Mac · Samantha"];
            auto name=[NSString stringWithUTF8String:page->voice->name.c_str()];
            [_voice addItemWithTitle:[@"Caramel-2 · " stringByAppendingString:name]];
        }
        _saved=nil;
        if (page->savedPCM) {
            [_voice selectItemAtIndex:1];
            _saved=[[SpeakButton alloc] initWithFrame:page->playRect];
            _saved.bordered=NO;
            _saved.target=self;
            _saved.action=@selector(playSaved:);
            _saved.toolTip=@"Play the original recording. Edits affect Speak only.";
            [page addSubview:_saved];
            NSRect r=page->playRect;
            CGFloat factor=NSWidth(r)/245.;
            auto note=label(NSMakeRect(NSMinX(r),NSMinY(r)-24*factor,NSWidth(r),22*factor));
            note.stringValue=@"Edits change the script only.";
            note.font=[NSFont systemFontOfSize:11*factor];
            note.textColor=[NSColor colorWithWhite:.3 alpha:1];
            note.drawsBackground=YES;
            note.backgroundColor=NSColor.whiteColor;
            [page addSubview:note];
        }
        NSArray *examples=@[
#ifdef WITH_VOICE
            @"Voice",
#endif
#ifdef WITH_DIGITS
            @"Digits",
#endif
#ifdef WITH_TAKE
            @"Saturn",
#endif
            @"Ada"];
        if (examples.count>1) {
            [_voice.menu addItem:[NSMenuItem separatorItem]];
            for (NSString *resource in examples) {
                [_voice addItemWithTitle:[NSString stringWithFormat:@"Open %@.pdf",resource]];
                _voice.lastItem.representedObject=resource;
            }
        }
        _voice.target=self;
        _voice.action=@selector(voiceChanged:);
        [_voice setAccessibilityLabel:@"Voice and PDF examples"];
        [content addSubview:_voice];
        _speak=[[SpeakButton alloc] initWithFrame:NSZeroRect];
        _speak.target=self;
        _speak.action=@selector(speak:);
        _speak.frame=NSMakeRect(width-147,41,123,37);
        _speak.controlSize=NSControlSizeLarge;
        _speak.bordered=NO;
        _speak.keyEquivalent=@"\r";
        _speak.keyEquivalentModifierMask=NSEventModifierFlagCommand;
        _tempo=_pitch=nil;
        _result=nil;
        if (page->action) {
            _speak.frame=page->runRect;
            _speak.printed=!page->action.digits;
            [page addSubview:_speak];
            NSRect box=page->resultRect;
            box.origin.y=NSMidY(box)-9;
            box.size.height=18;
            _result=label(box);
            _result.textColor=[NSColor colorWithSRGBRed:.20 green:.17 blue:.15 alpha:1];
            _result.font=[NSFont systemFontOfSize:12];
            _result.lineBreakMode=NSLineBreakByTruncatingTail;
            [page addSubview:_result];
            if (!page->action.digits) {
                _voice.frame=NSMakeRect(141,42,174,35);
                _tempo=[[NSPopUpButton alloc] initWithFrame:NSMakeRect(323,42,124,35) pullsDown:NO];
                for (int value : {75,90,100,115,130}) {
                    [_tempo addItemWithTitle:[NSString stringWithFormat:@"Speed %g×",value/100.]];
                    _tempo.lastItem.tag=value;
                }
                [_tempo selectItemWithTag:100];
                _pitch=[[NSPopUpButton alloc] initWithFrame:NSMakeRect(450,42,125,35) pullsDown:NO];
                for (int i=-4;i<=4;++i) {
                    [_pitch addItemWithTitle:i?[NSString stringWithFormat:@"Pitch %+d",i]:@"Pitch 0"];
                    _pitch.lastItem.tag=i;
                }
                [_pitch selectItemWithTag:0];
                for (NSPopUpButton *button in @[_tempo,_pitch]) {
                    button.controlSize=NSControlSizeLarge;
                    button.target=self;
                    button.action=@selector(voiceChanged:);
                    [content addSubview:button];
                }
            }
        } else [content addSubview:_speak];
        _status=label(NSMakeRect(30,13,width-157,20));
        _status.lineBreakMode=NSLineBreakByTruncatingTail;
        [content addSubview:_status];
        _counter=label(NSMakeRect(width-122,13,91,20));
        _counter.alignment=NSTextAlignmentRight;
        [content addSubview:_counter];
        if (!_window) {
            _window=[[NSWindow alloc] initWithContentRect:content.frame
                  styleMask:NSWindowStyleMaskTitled|NSWindowStyleMaskClosable|NSWindowStyleMaskMiniaturizable
                  backing:NSBackingStoreBuffered defer:NO];
            _window.releasedWhenClosed=NO;
        }
        _window.title=[@"Caramel Reader    /    " stringByAppendingString:url.lastPathComponent];
        [_window setContentSize:content.frame.size];
        _window.contentView=content;
        [self voiceChanged:nil];
        [self controls];
        [_window center];
        [_window makeFirstResponder:page->editor];
#ifndef OFFSCREEN
        [_window makeKeyAndOrderFront:nil];
#endif
        return YES;
    } catch (const std::exception &e) {
        auto message=[NSString stringWithUTF8String:e.what()];
        if (_page) [self status:message];
        else {
            _failedOpen=YES;
            fprintf(stderr,"%s\n",e.what());
        }
        return NO;
    }
}
- (void)open:(id)sender {
    if (_busy) return;
    NSOpenPanel *p=NSOpenPanel.openPanel;
    p.allowedContentTypes=@[UTTypePDF];
    p.prompt=@"Open script";
    if ([p runModal]==NSModalResponseOK) [self load:p.URL];
}
- (BOOL)application:(NSApplication *)application openFile:(NSString *)file {
    return [self load:[NSURL fileURLWithPath:file]];
}
- (void)applicationDidFinishLaunching:(NSNotification *)note {
    menu(self);
    NSString *first=@"Ada";
#ifdef WITH_VOICE
    first=@"Voice";
#elif defined(WITH_DIGITS)
    first=@"Digits";
#endif
    if (!_page && ![self load:[NSBundle.mainBundle URLForResource:first withExtension:@"pdf"]]) {
        [NSApp terminate:nil];
        return;
    }
    if (_failedOpen) [self status:@"Unsupported file. Showing the built-in example."];
    [NSApp activate];
}
- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender { return YES; }
- (void)applicationWillTerminate:(NSNotification *)notification { [_speech cancel]; [_player stop]; }
- (void)audioPlayerDidFinishPlaying:(AVAudioPlayer *)player successfully:(BOOL)flag {
    if (player!=_player) return;
    _playingTake=NO;
    _busy=NO;
    [self controls];
    [self status:flag?[NSString stringWithFormat:@"Finished  /  %.2f seconds",player.duration]:@"Playback stopped."];
}
- (BOOL)playWave:(NSData *)wave {
    _player=wave?[[AVAudioPlayer alloc] initWithData:wave error:nil]:nil;
    if (!_player) return NO;
    _player.delegate=self;
#ifdef OFFSCREEN
    _captured=wave;
    [self audioPlayerDidFinishPlaying:_player successfully:YES];
#else
    if ([_player play]) [self status:[NSString stringWithFormat:@"Playing  /  %.2f seconds",_player.duration]];
    else [self audioPlayerDidFinishPlaying:_player successfully:NO];
#endif
    return YES;
}
- (void)playSaved:(id)sender {
    if (_playingTake) {
        [self stop];
        [self status:@"Stopped."];
        return;
    }
    if (_busy || !_page->savedPCM) return;
    _busy=_playingTake=YES;
    [self controls];
    if (![self playWave:[Speech wrapPCM:_page->savedPCM rate:caramel::sample_rate]]) {
        [self stop];
        [self status:@"Unable to play this take."];
    }
}
- (void)speak:(id)sender {
    if (_busy) {
        [self stop];
        [self status:@"Stopped."];
        _result.stringValue=@"Stopped.";
        return;
    }
    NSString *line=nil;
    try { line=[_page line]; }
    catch(const std::exception &e) { [self status:[NSString stringWithUTF8String:e.what()]]; return; }
    BOOL model=!_page->action && _voice.indexOfSelectedItem==1;
    if (model && !_weights) {
#ifdef OFFSCREEN
        return;
#else
        auto p=NSOpenPanel.openPanel;
        p.canChooseDirectories=YES;
        p.canChooseFiles=NO;
        p.prompt=@"Use model";
        p.message=@"Choose the Original folder containing the five Caramel-2 model files.";
        if ([p runModal]!=NSModalResponseOK) return;
        _weights=p.URL;
#endif
    }
    _busy=YES;
    [self controls];
    if (_page->action) {
        [self status:@"Generating speech from the verified PDF…"];
        _result.stringValue=@"Rendering…";
    } else [self status:model?@"Generating speech with Caramel-2…":@"Preparing the Mac voice…"];
    [_speech render:line card:_page->voice weights:model?_weights:nil action:_page->action
             tempo:_tempo?_tempo.selectedItem.tag/100.:1 pitch:_pitch.selectedItem.tag
              done:^(NSData *wave,NSString *error) {
        if (self->_result) {
            self->_result.stringValue=error?:@"Unable to generate audio.";
            self->_result.toolTip=error;
        }
        if (![self playWave:wave]) {
            if (model) self->_weights=nil;
            self->_busy=NO;
            [self controls];
            [self status:error?:@"Unable to play this line."];
        }
    }];
}
#ifdef OFFSCREEN
- (int)check:(int)argc argv:(char **)argv {
    if (argc<5 || ![self load:[NSURL fileURLWithPath:@(argv[1])]]) return 1;
    BOOL saved=[@(argv[2]) isEqualToString:@"--play-saved"];
    if (saved && !_saved) return 1;
    if (!saved && ![@(argv[2]) isEqualToString:@"--stored"]) _page->editor.string=@(argv[2]);
    if (argc>6 && _page->action) {
        [_tempo selectItemWithTag:atoi(argv[5])];
        [_pitch selectItemWithTag:atoi(argv[6])];
    } else if (argc>5) {
        _weights=[NSURL fileURLWithPath:@(argv[5])];
        [_voice selectItemAtIndex:1];
    }
    [self voiceChanged:nil];
    [self controls];
    auto content=_window.contentView;
    [content layoutSubtreeIfNeeded];
    auto rep=[content bitmapImageRepForCachingDisplayInRect:content.bounds];
    [content cacheDisplayInRect:content.bounds toBitmapImageRep:rep];
    auto image=[rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    if (![image writeToFile:@(argv[3]) atomically:NO]) return 2;
    auto started=NSProcessInfo.processInfo.systemUptime;
    [(saved?_saved:_speak) performClick:nil];
    auto end=[NSDate dateWithTimeIntervalSinceNow:90];
    while(_busy && end.timeIntervalSinceNow>0)
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.01]];
    if (_result) printf("elapsed %.3f ms | %s\n",
                        (NSProcessInfo.processInfo.systemUptime-started)*1000,_result.stringValue.UTF8String);
    printf("%s | %s | %s | %zu bytes\n",_voice.title.UTF8String,_page->editor.string.UTF8String,
           _status.stringValue.UTF8String,_captured.length);
    return [_captured writeToFile:@(argv[4]) options:NSDataWritingWithoutOverwriting error:nil]?0:3;
}
#endif
@end

int main(int argc,char **argv) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        __attribute__((objc_precise_lifetime)) Reader *reader=[Reader new];
#ifdef OFFSCREEN
        [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
        return [reader check:argc argv:argv];
#else
        NSApp.delegate=reader;
        [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
        [NSApp run];
        return 0;
#endif
    }
}
