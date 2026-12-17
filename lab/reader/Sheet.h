// SPDX-License-Identifier: Apache-2.0
#pragma once
#import <AppKit/AppKit.h>
#include "caramel.hpp"
#import "Pinned.h"

using Card = std::shared_ptr<const caramel::VoiceCard>;

// Draw only the static Core Graphics page. Native controls handle all input.
// Only a pinned document can supply one audited button action.
@interface CastPage : NSView {
@public
    CGPDFDocumentRef pdf;
    NSTextView *editor;
    Card voice;
    NSData *savedPCM;
    NSRect playRect;
    Pinned *action;
    NSRect runRect, resultRect, drawingRect;
    NSInteger maxLength;
}
- (instancetype)initWithURL:(NSURL *)url maxHeight:(CGFloat)height;
- (NSString *)line;
@end
