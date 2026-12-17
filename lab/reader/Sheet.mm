// SPDX-License-Identifier: Apache-2.0
#import "Sheet.h"
#include "card.hpp"
#include <cmath>
#include <string_view>

namespace {
using D = CGPDFDictionaryRef;
using A = CGPDFArrayRef;

void check(bool ok) {
    if (!ok) throw std::runtime_error("Open an original Cast script PDF with an attached voice card or take.");
}
bool has(D d, const char *key) {
    CGPDFObjectRef o;
    return d && CGPDFDictionaryGetObject(d, key, &o);
}
D dict(D d, const char *key) {
    D value=nullptr;
    check(d && CGPDFDictionaryGetDictionary(d,key,&value));
    return value;
}
A array(D d,const char *key,size_t count) {
    A value;
    check(CGPDFDictionaryGetArray(d,key,&value) && CGPDFArrayGetCount(value)==count);
    return value;
}
D item(A a,size_t index) {
    D value=nullptr;
    check(CGPDFArrayGetDictionary(a,index,&value));
    return value;
}
NSString *text(D d,const char *key) {
    CGPDFStringRef s;
    if (!d || !CGPDFDictionaryGetString(d,key,&s)) return nil;
    return CFBridgingRelease(CGPDFStringCopyTextString(s));
}
bool named(D d,const char *key,const char *value) {
    const char *s;
    return CGPDFDictionaryGetName(d,key,&s) && std::string_view(s)==value;
}
void passive(D d) {
    for (const char *key : {"A","AA","OpenAction","JS","JavaScript","XFA","RichMediaContent"})
        check(!has(d,key));
}

D fileSpec(D root) {
    D names=dict(root,"Names");
    passive(names);
    A files=array(dict(names,"EmbeddedFiles"),"Names",2);
    D spec=item(files,1);
    passive(spec);
    return spec;
}

// Core Graphics draws only page content. Do not give annotation actions to a
// viewer or media player. Accept a single inert link and a standard Screen
// only when it refers to the same embedded Filespec as the script attachment.
D scriptWidget(D body,D spec,bool take) {
    A annots=nullptr;
    check(CGPDFDictionaryGetArray(body,"Annots",&annots));
    size_t count=CGPDFArrayGetCount(annots);
    check(count>=1 && count<=(take?3:1));
    D widget=nullptr;
    bool screen=false,link=false;
    for (size_t i=0;i<count;i++) {
        D d=item(annots,i);
        if (named(d,"Subtype","Widget")) {
            check(!widget);
            widget=d;
            continue;
        }
        check(take && !has(d,"AA") && !has(d,"JS"));
        D act=dict(d,"A");
        passive(act);
        check(!has(act,"Next"));
        if (named(d,"Subtype","Link")) {
            check(!link && named(act,"S","URI"));
            link=true;
            continue;
        }
        CGPDFInteger op=-1;
        check(!screen && named(d,"Subtype","Screen") && named(act,"S","Rendition")
              && dict(act,"AN")==d && CGPDFDictionaryGetInteger(act,"OP",&op) && op==0);
        D rendition=dict(act,"R"), clip=dict(rendition,"C");
        check(named(rendition,"S","MR") && named(clip,"S","MCD")
              && [text(clip,"CT") isEqualToString:@"audio/wav"] && dict(clip,"D")==spec);
        screen=true;
    }
    check(widget);
    return widget;
}

Card attached(D spec,NSString *subject,bool take,NSData **pcm) {
    CGPDFStreamRef stream;
    check(CGPDFDictionaryGetStream(dict(spec,"EF"),"F",&stream));
    D props=CGPDFStreamGetDictionary(stream);
    CGPDFInteger bytes=0;
    check(!has(props,"Filter") && !has(props,"F") && CGPDFDictionaryGetInteger(props,"Length",&bytes)
          && bytes>=100 && size_t(bytes)<=(take?caramel::max_take_bytes:1600000));
    NSData *data=CFBridgingRelease(CGPDFStreamCopyData(stream,nullptr));
    check(data && data.length==NSUInteger(bytes));
    const auto *p=static_cast<const uint8_t *>(data.bytes);
    // The native parser bounds every offset, checks canonical 48 kHz PCM,
    // validates both hashes and parses exactly one non-recursive C2V1 card.
    auto card=std::make_shared<caramel::VoiceCard>(caramel::parse_card({p,p+bytes},take));
    NSMutableString *ids=[NSMutableString stringWithString:take?@"Caramel Cast C2T1 ":@"Caramel Cast C2V1 "];
    for (auto i=bytes-32; i<bytes; ++i) [ids appendFormat:@"%02x",p[i]];
    if (take) {
        // The nested card ends immediately before the outer 32-byte digest.
        uint32_t count;
        std::memcpy(&count,p+40,4);
        check(count<=bytes-100 && !std::memcmp(p+44+count,"tAKE",4));
        [ids appendString:@" "];
        for (auto i=bytes-64; i<bytes-32; ++i) [ids appendFormat:@"%02x",p[i]];
        *pcm=[NSData dataWithBytes:p+44 length:count];
    }
    check([ids isEqualToString:subject]);
    return card;
}
void validLine(NSString *s, NSInteger maxLength) {
    if (!s || s.length>NSUInteger(maxLength))
        throw std::runtime_error("Shorten the script to the field limit.");
    for (NSUInteger i=0;i<s.length;++i) {
        auto u=[s characterAtIndex:i];
        if (u<32 && u!=9 && u!=10 && u!=13)
            throw std::runtime_error("Use plain text in the script.");
    }
}
} // namespace

@implementation CastPage
- (instancetype)initWithURL:(NSURL *)url maxHeight:(CGFloat)height {
    self=[super initWithFrame:NSZeroRect];
    if (!self) return nil;
    NSNumber *size=nil, *regular=nil;
    check(url.fileURL && [url getResourceValue:&regular forKey:NSURLIsRegularFileKey error:nil]
          && regular.boolValue && [url getResourceValue:&size forKey:NSURLFileSizeKey error:nil]
          && size.longLongValue>8 && size.longLongValue<=(8<<20));
    NSFileHandle *handle=[NSFileHandle fileHandleForReadingFromURL:url error:nil];
    NSData *bytes=[handle readDataUpToLength:(8<<20)+1 error:nil];
    [handle closeAndReturnError:nil];
    check(bytes.length == size.unsignedIntegerValue && std::memcmp(bytes.bytes,"%PDF-",5)==0);
    auto source=CGDataProviderCreateWithCFData((__bridge CFDataRef)bytes);
    check(source);
    pdf=CGPDFDocumentCreateWithProvider(source);
    CGDataProviderRelease(source);
    check(pdf && !CGPDFDocumentIsEncrypted(pdf) && CGPDFDocumentGetNumberOfPages(pdf)==1);
    auto page=CGPDFDocumentGetPage(pdf,1);
    check(page && CGPDFPageGetRotationAngle(page)==0);
    auto box=CGPDFPageGetBoxRect(page,kCGPDFMediaBox);
    action=[Pinned fromPage:pdf bytes:bytes];
    NSString *script=nil;
    NSRect rect;
    CGFloat crop=0;
    if (action) {
        script=action.script;
        maxLength=action.limit;
        rect=action.lineRect;
        // Omit the browser-only copy / link instructions. In this window
        // the native audio controls occupy that part of the page.
        crop=action.digits ? NSMinY(action.resultRect)-12 : NSMinY(action.runRect)-20;
    } else {
        auto subject=text(CGPDFDocumentGetInfo(pdf),"Subject");
        bool take=[subject hasPrefix:@"Caramel Cast C2T1 "];
        check(bytes.length<=(take?caramel::max_take_bytes+500000:2500000)
              && box.origin.x==0 && box.origin.y==0 &&
              box.size.width==612 && box.size.height>=400 && box.size.height<=850);
        D root=CGPDFDocumentGetCatalog(pdf), body=CGPDFPageGetDictionary(page);
        check(root && body);
        D form=dict(root,"AcroForm");
        D f=item(array(form,"Fields",1),0);
        D spec=fileSpec(root), w=scriptWidget(body,spec,take);
        for (auto obj : {root,body,form,f,w}) passive(obj);
        check(named(f,"FT","Tx") && named(w,"Subtype","Widget")
              && [text(f,"T") isEqualToString:@"cast_script"]);
        if (has(w,"Parent")) check(dict(w,"Parent")==f && item(array(f,"Kids",1),0)==w);
        else check(w==f && !has(f,"Kids"));
        script=text(f,"V") ?: @"";
        if (has(w,"V")) check([text(w,"V") isEqualToString:script]);
        CGPDFInteger limit=600;
        if (has(f,"MaxLen")) check(CGPDFDictionaryGetInteger(f,"MaxLen",&limit));
        check(limit>0 && limit<=600);
        maxLength=limit;
        validLine(script,maxLength);
        NSData *pcm=nil;
        voice=attached(spec,subject,take,&pcm);
        savedPCM=pcm;
        A bounds=array(w,"Rect",4);
        CGFloat values[4];
        for (int i=0;i<4;++i)
            check(CGPDFArrayGetNumber(bounds,i,values+i) && std::isfinite(values[i]));
        rect=NSMakeRect(values[0],values[1],values[2]-values[0],values[3]-values[1]);
    }
    if (savedPCM) {
        // Cast exports letter-size take sheets. Keep the native play control
        // clear of the editable area and remove the studio-only footer.
        check(box.size.height==792 && NSMinY(rect)>=250 && NSMaxY(rect)<=490);
        crop=246;
    }
    check(NSContainsRect(box,rect) && rect.size.width>=120 && rect.size.height>=25);
    CGFloat scale=std::min(1.,height/(box.size.height-crop));
    auto fit=[=](NSRect r) {
        return NSMakeRect(r.origin.x*scale,(r.origin.y-crop)*scale,r.size.width*scale,r.size.height*scale);
    };
    [self setFrameSize:NSMakeSize(box.size.width*scale,(box.size.height-crop)*scale)];
    drawingRect=fit(box);
    if (savedPCM) playRect=fit(NSMakeRect(324,580,245,58));
    if (action) {
        runRect=fit(action.runRect);
        resultRect=fit(action.resultRect);
    }
    rect=fit(rect);
    auto scroll=[[NSScrollView alloc] initWithFrame:rect];
    scroll.hasVerticalScroller=YES;
    scroll.autohidesScrollers=YES;
    editor=[[NSTextView alloc] initWithFrame:NSMakeRect(0,0,rect.size.width,rect.size.height)];
    editor.richText=NO;
    editor.importsGraphics=NO;
    editor.allowsUndo=YES;
    editor.automaticLinkDetectionEnabled=NO;
    editor.automaticDataDetectionEnabled=NO;
    editor.font=[NSFont fontWithName:@"Helvetica" size:(action.digits?22:17)*scale];
    editor.textColor=[NSColor colorWithSRGBRed:.16 green:.13 blue:.12 alpha:1];
    editor.backgroundColor=NSColor.whiteColor;
    editor.insertionPointColor=NSColor.blackColor;
    editor.string=script;
    editor.textContainer.widthTracksTextView=YES;
    editor.verticallyResizable=YES;
    editor.autoresizingMask=NSViewWidthSizable;
    [editor setAccessibilityLabel:@"Editable script"];
    if (savedPCM) {
        scroll.borderType=NSLineBorder;
        editor.textContainerInset=NSMakeSize(7,5);
    }
    scroll.documentView=editor;
    [self addSubview:scroll];
    return self;
}
- (void)dealloc {
    if (pdf) CGPDFDocumentRelease(pdf);
}
- (NSString *)line {
    validLine(editor.string,maxLength);
    auto s=[editor.string stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if (!s.length) throw std::runtime_error("Type a line before pressing Speak.");
    return [s copy];
}
- (void)drawRect:(NSRect)rect {
    auto context=NSGraphicsContext.currentContext.CGContext;
    auto page=CGPDFDocumentGetPage(pdf,1);
    CGContextSaveGState(context);
    CGContextClipToRect(context,self.bounds);
    CGContextConcatCTM(context,CGPDFPageGetDrawingTransform(page,kCGPDFMediaBox,drawingRect,0,true));
    CGContextDrawPDFPage(context,page);
    CGContextRestoreGState(context);
}
@end
