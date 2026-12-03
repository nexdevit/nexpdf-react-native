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
    BOOL _pendingReader; // an openReaderForResult call is waiting (main queue only)
}


RCT_EXPORT_MODULE(NexPdf)

+ (BOOL)requiresMainQueueSetup { return NO; }

- (NSArray<NSString *> *)supportedEvents { return @[@"NexPdfReaderEvent", @"NexPdfTsaRequest"]; }
- (void)startObserving { _listening = YES; }
- (void)stopObserving { _listening = NO; }

// The bridge's own serial queue: it stays free while an engine call waits (for resolveTsa).
- (dispatch_queue_t)methodQueue {
    static dispatch_queue_t queue;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ queue = dispatch_queue_create("com.nexdevit.nexpdf.rn", DISPATCH_QUEUE_SERIAL); });
    return queue;
}

// PDF work is CPU-bound; one serial queue keeps calls on a document in order and off the UI.
// invoke is enqueued from the serial methodQueue, so calls run in the order JS made them.
static dispatch_queue_t NexPdfWorkQueue(void) {
    static dispatch_queue_t queue;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ queue = dispatch_queue_create("com.nexdevit.nexpdf.rn.work", DISPATCH_QUEUE_SERIAL); });
    return queue;
}

RCT_EXPORT_METHOD(invoke:(NSString *)requestJson
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
    dispatch_async(NexPdfWorkQueue(), ^{
        char *out = nexpdf_invoke(requestJson.UTF8String);
        NSString *reply = out ? [NSString stringWithUTF8String:out] : nil;
        nexpdf_free_string(out);
        resolve(reply ?: @"{\"ok\":false,\"error\":\"no reply\"}");
    });
}

// NexPdf.setTsaCallback in JS: a NexPDF call that needs a time-stamp sends "NexPdfTsaRequest"
// {id, request (base64)} and waits on the work queue, up to timeoutMs, for resolveTsa (which
// runs here on methodQueue, never on the blocked work queue).
RCT_EXPORT_METHOD(setTsaEnabled:(BOOL)enabled
                  timeoutMs:(double)timeoutMs
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
    if (enabled) {
        __weak NexPdf *weakSelf = self;
        [NexPdfTsaBridge.shared enableWithTimeoutMs:timeoutMs emit:^BOOL(NSInteger requestId, NSString *requestBase64) {
            NexPdf *strongSelf = weakSelf;
            if (!strongSelf || !strongSelf->_listening) return NO;
            [strongSelf sendEventWithName:@"NexPdfTsaRequest" body:@{@"id": @(requestId), @"request": requestBase64}];
            return YES;
        }];
    } else {
        [NexPdfTsaBridge.shared disable];
    }
    resolve(@YES);
}

RCT_EXPORT_METHOD(resolveTsa:(double)requestId
                  responseBase64:(nullable NSString *)responseBase64
                  error:(nullable NSString *)error
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
    resolve(@([NexPdfTsaBridge.shared resolveWithId:(NSInteger)requestId responseBase64:responseBase64 error:error]));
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

// Resolves when the reader is dismissed: {modified, fileName, path?} (path: the saved PDF in the caches directory).
RCT_EXPORT_METHOD(openReaderForResult:(nullable NSString *)documentBase64
                  fileName:(NSString *)fileName
                  configJson:(NSString *)configJson
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
    __weak NexPdf *weakSelf = self;
    dispatch_async(dispatch_get_main_queue(), ^{
        if (self->_pendingReader) { reject(@"NEXPDF", @"a reader is already open for a result", nil); return; }
        UIViewController *host = RCTPresentedViewController();
        if (!host) { reject(@"NEXPDF", @"no view controller to present the reader from", nil); return; }
        self->_pendingReader = YES;
        NSString *error = [NexPdfReaderBridge presentFrom:host documentBase64:documentBase64 fileName:fileName
                                               configJSON:configJson onEvent:^(NSString *type, NSString *data) {
            NexPdf *strongSelf = weakSelf;
            if (strongSelf && strongSelf->_listening) {
                [strongSelf sendEventWithName:@"NexPdfReaderEvent" body:@{@"type": type, @"data": data}];
            }
        } onFinish:^(NSDictionary<NSString *, id> *result) {
            NexPdf *strongSelf = weakSelf;
            if (strongSelf) strongSelf->_pendingReader = NO;
            resolve(result);
        }];
        if (error) { self->_pendingReader = NO; reject(@"NEXPDF", error, nil); }
    });
}

// openReader / openReaderForResult with the document read natively from a file (a path or a
// file:// URL), so it does not cross the bridge as base64.
RCT_EXPORT_METHOD(openReaderPath:(NSString *)documentPath
                  fileName:(NSString *)fileName
                  configJson:(NSString *)configJson
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
    __weak NexPdf *weakSelf = self;
    dispatch_async(dispatch_get_main_queue(), ^{
        UIViewController *host = RCTPresentedViewController();
        if (!host) { reject(@"NEXPDF", @"no view controller to present the reader from", nil); return; }
        NSString *error = [NexPdfReaderBridge presentFrom:host documentPath:documentPath fileName:fileName
                                               configJSON:configJson onEvent:^(NSString *type, NSString *data) {
            NexPdf *strongSelf = weakSelf;
            if (strongSelf && strongSelf->_listening) {
                [strongSelf sendEventWithName:@"NexPdfReaderEvent" body:@{@"type": type, @"data": data}];
            }
        } onFinish:nil];
        if (error) reject(@"NEXPDF", error, nil); else resolve(@YES);
    });
}

RCT_EXPORT_METHOD(openReaderPathForResult:(NSString *)documentPath
                  fileName:(NSString *)fileName
                  configJson:(NSString *)configJson
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
    __weak NexPdf *weakSelf = self;
    dispatch_async(dispatch_get_main_queue(), ^{
        if (self->_pendingReader) { reject(@"NEXPDF", @"a reader is already open for a result", nil); return; }
        UIViewController *host = RCTPresentedViewController();
        if (!host) { reject(@"NEXPDF", @"no view controller to present the reader from", nil); return; }
        self->_pendingReader = YES;
        NSString *error = [NexPdfReaderBridge presentFrom:host documentPath:documentPath fileName:fileName
                                               configJSON:configJson onEvent:^(NSString *type, NSString *data) {
            NexPdf *strongSelf = weakSelf;
            if (strongSelf && strongSelf->_listening) {
                [strongSelf sendEventWithName:@"NexPdfReaderEvent" body:@{@"type": type, @"data": data}];
            }
        } onFinish:^(NSDictionary<NSString *, id> *result) {
            NexPdf *strongSelf = weakSelf;
            if (strongSelf) strongSelf->_pendingReader = NO;
            resolve(result);
        }];
        if (error) { self->_pendingReader = NO; reject(@"NEXPDF", error, nil); }
    });
}

RCT_EXPORT_METHOD(readResultFile:(NSString *)path
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
    NSString *error = nil;
    NSString *b64 = [NexPdfReaderBridge readResultWithPath:path error:&error];
    if (b64) resolve(b64); else reject(@"NEXPDF", error ?: @"cannot read the result file", nil);
}

RCT_EXPORT_METHOD(discardResultFile:(NSString *)path
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
    [NexPdfReaderBridge discardResultWithPath:path];
    resolve(@YES);
}

RCT_EXPORT_METHOD(closeReader:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
    dispatch_async(dispatch_get_main_queue(), ^{
        [NexPdfReaderBridge close];
        resolve(@YES);
    });
}

@end
