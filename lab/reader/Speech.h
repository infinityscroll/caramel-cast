// SPDX-License-Identifier: Apache-2.0
#pragma once
#import "Sheet.h"

typedef void (^Completion)(NSData *wave, NSString *report);

@interface Speech : NSObject
+ (NSData *)wrapPCM:(NSData *)pcm rate:(uint32_t)rate;
- (void)render:(NSString *)line card:(Card)voice weights:(NSURL *)weights
        action:(Pinned *)action tempo:(double)tempo pitch:(NSInteger)pitch done:(Completion)done;
- (void)cancel;
@end
