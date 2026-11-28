// iOS side of @nexdevit/nexpdf-react-native: every NexPDF call is one JSON string through nexpdf_invoke;
// the ready-made reader (NexPdfUI) opens with openReader and reports "NexPdfReaderEvent".
#import <React/RCTEventEmitter.h>
#import <React/RCTUtils.h>
#include "nexpdf.h"
#if __has_include(<nexpdf_react_native/nexpdf_react_native-Swift.h>)
#import <nexpdf_react_native/nexpdf_react_native-Swift.h>
#else
#import "nexpdf_react_native-Swift.h"
#endif

@interface NexPdf : RCTEventEmitter
@end

@implementation NexPdf {
    BOOL _listening;
}

RCT_EXPORT_MODULE(NexPdf)

+ (BOOL)requiresMainQueueSetup { return NO; }

- (NSArray<NSString *> *)supportedEvents { return @[@"NexPdfReaderEvent"]; }
- (void)startObserving { _listening = YES; }
- (void)stopObserving { _listening = NO; }

// PDF work is CPU-bound; a serial queue keeps calls on a document in order and off the UI.
- (dispatch_queue_t)methodQueue {
    static dispatch_queue_t queue;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ queue = dispatch_queue_create("com.nexdevit.nexpdf.rn", DISPATCH_QUEUE_SERIAL); });
    return queue;
}

RCT_EXPORT_METHOD(invoke:(NSString *)requestJson
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
    char *out = nexpdf_invoke(requestJson.UTF8String);
    NSString *reply = out ? [NSString stringWithUTF8String:out] : nil;
    nexpdf_free_string(out);
    resolve(reply ?: @"{\"ok\":false,\"error\":\"no reply\"}");
}

RCT_EXPORT_METHOD(openReader:(nullable NSString *)documentBase64
                  fileName:(NSString *)fileName
                  configJson:(NSString *)configJson
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
    __weak NexPdf *weakSelf = self;
    dispatch_async(dispatch_get_main_queue(), ^{
        UIViewController *host = RCTPresentedViewController();
        if (!host) { reject(@"NEXPDF", @"no view controller to present the reader from", nil); return; }
        NSString *error = [NexPdfReaderBridge presentFrom:host documentBase64:documentBase64 fileName:fileName
                                               configJSON:configJson onEvent:^(NSString *type, NSString *data) {
            NexPdf *strongSelf = weakSelf;
            if (strongSelf && strongSelf->_listening) {
                [strongSelf sendEventWithName:@"NexPdfReaderEvent" body:@{@"type": type, @"data": data}];
            }
        }];
        if (error) reject(@"NEXPDF", error, nil); else resolve(@YES);
    });
}

RCT_EXPORT_METHOD(closeReader:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
    dispatch_async(dispatch_get_main_queue(), ^{
        [NexPdfReaderBridge close];
        resolve(@YES);
    });
}

@end
