// SPDX-License-Identifier: Apache-2.0
#pragma once
#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>

// Data-only bridge for a very small set of audited button actions.
@interface Pinned : NSObject
@property(nonatomic,readonly) BOOL digits;
@property(nonatomic,readonly) NSString *script;
@property(nonatomic,readonly) NSUInteger limit;
@property(nonatomic,readonly) uint32_t rate;
@property(nonatomic,readonly) CGRect lineRect;
@property(nonatomic,readonly) CGRect runRect;
@property(nonatomic,readonly) CGRect resultRect;
@property(nonatomic,readonly) NSString *ready;
+ (instancetype)fromPage:(CGPDFDocumentRef)pdf bytes:(NSData *)bytes;
- (NSData *)pcm:(NSString *)line tempo:(double)tempo pitch:(NSInteger)pitch result:(NSString **)status;
@end
