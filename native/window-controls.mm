// Copyright (c) HANCRAFT contributors. MIT license; public AppKit/QuartzCore only.
#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#include <node_api.h>
#include <cstring>

@interface HCWindowControls : NSObject
@property(nonatomic, weak) NSWindow* window;
@property(nonatomic, strong) NSMutableArray* observers;
@property(nonatomic, strong) NSArray* originals;
@property(nonatomic) BOOL suspended;
@property(nonatomic) BOOL disposed;
- (instancetype)initWithWindow:(NSWindow*)window;
- (void)apply;
- (void)restore;
- (void)dispose;
@end

static const NSWindowButton kinds[] = {NSWindowCloseButton, NSWindowMiniaturizeButton, NSWindowZoomButton};
@implementation HCWindowControls
- (instancetype)initWithWindow:(NSWindow*)window {
  self = [super init];
  if (!self) return nil;
  self.window = window;
  self.observers = [NSMutableArray array];
  NSMutableArray* originals = [NSMutableArray array];
  for (NSWindowButton kind : kinds) {
    NSButton* button = [window standardWindowButton:kind];
    if (!button) return nil;
    [originals addObject:@{
      @"frame": [NSValue valueWithRect:button.frame], @"wantsLayer": @(button.wantsLayer),
      @"masksToBounds": @(button.layer.masksToBounds), @"cornerRadius": @(button.layer.cornerRadius),
    }];
  }
  self.originals = originals;
  __weak HCWindowControls* weakSelf = self;
  NSNotificationCenter* center = NSNotificationCenter.defaultCenter;
  for (NSNotificationName name in @[NSWindowDidResizeNotification, NSWindowDidEndLiveResizeNotification,
                                    NSWindowDidDeminiaturizeNotification, NSWindowDidExposeNotification]) {
    [self.observers addObject:[center addObserverForName:name object:window queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification*) {
      // Electron may reposition native controls during its own resize callback.
      // Apply at the next main-queue turn, after the native layout completes.
      dispatch_async(dispatch_get_main_queue(), ^{ [weakSelf apply]; });
    }]];
  }
  // AppKit can lay out the titlebar after a window is shown without a resize.
  // Observe the standard button frames instead of polling or replacing them.
  for (NSWindowButton kind : kinds) {
    NSButton* button = [window standardWindowButton:kind];
    button.postsFrameChangedNotifications = YES;
    [self.observers addObject:[center addObserverForName:NSViewFrameDidChangeNotification object:button queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification*) {
      dispatch_async(dispatch_get_main_queue(), ^{ [weakSelf apply]; });
    }]];
  }
  [self.observers addObject:[center addObserverForName:NSWindowWillEnterFullScreenNotification object:window queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification*) {
    HCWindowControls* current = weakSelf;
    current.suspended = YES; [current restore];
  }]];
  [self.observers addObject:[center addObserverForName:NSWindowWillExitFullScreenNotification object:window queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification*) {
    weakSelf.suspended = YES;
  }]];
  [self.observers addObject:[center addObserverForName:NSWindowDidExitFullScreenNotification object:window queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification*) {
    weakSelf.suspended = NO;
    dispatch_async(dispatch_get_main_queue(), ^{ [weakSelf apply]; });
  }]];
  [self.observers addObject:[center addObserverForName:NSWindowWillCloseNotification object:window queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification*) { [weakSelf dispose]; }]];
  [self apply];
  return self;
}
- (void)apply {
  NSWindow* window = self.window;
  if (self.disposed || self.suspended || !window || (window.styleMask & NSWindowStyleMaskFullScreen)) return;
  [CATransaction begin]; [CATransaction setDisableActions:YES];
  for (NSUInteger index = 0; index < 3; index++) {
    NSButton* button = [window standardWindowButton:kinds[index]];
    // Keep the standard NSButton, native action/target and accessibility role.
    // Circle pixel center is 18.75pt at 2x, matching the reference's 18.8pt rounding.
    // The native titlebar parent can move by 2pt during Electron resize.
    // Convert from window coordinates so the visible top inset stays fixed.
    NSRect frame = NSMakeRect(13 + index * 20, window.frame.size.height - 25, 12, 12);
    NSRect target = [button.superview convertRect:frame fromView:nil];
    if (NSEqualRects(button.frame, target) && button.layer.masksToBounds && button.layer.cornerRadius == 6) continue;
    button.frame = target;
    button.wantsLayer = YES;
    button.layer.masksToBounds = YES;
    button.layer.cornerRadius = 6;
    [button setNeedsDisplay:YES];
  }
  [CATransaction commit];
}
- (void)restore {
  NSWindow* window = self.window;
  if (!window) return;
  [CATransaction begin]; [CATransaction setDisableActions:YES];
  for (NSUInteger index = 0; index < self.originals.count; index++) {
    NSButton* button = [window standardWindowButton:kinds[index]];
    NSDictionary* original = self.originals[index];
    button.frame = [original[@"frame"] rectValue];
    button.layer.masksToBounds = [original[@"masksToBounds"] boolValue];
    button.layer.cornerRadius = [original[@"cornerRadius"] doubleValue];
    button.wantsLayer = [original[@"wantsLayer"] boolValue];
    [button setNeedsDisplay:YES];
  }
  [CATransaction commit];
}
- (void)dispose {
  if (self.disposed) return;
  self.disposed = YES;
  for (id observer in self.observers) [NSNotificationCenter.defaultCenter removeObserver:observer];
  [self.observers removeAllObjects];
  self.window = nil;
}
@end

static NSWindow* windowFor(napi_env env, napi_value value) {
  bool isBuffer = false; void* data = nullptr; size_t length = 0;
  if (!value || napi_is_buffer(env, value, &isBuffer) != napi_ok || !isBuffer ||
      napi_get_buffer_info(env, value, &data, &length) != napi_ok || length != sizeof(void*)) {
    napi_throw_type_error(env, nullptr, "A native NSView handle buffer is required."); return nil;
  }
  if (![NSThread isMainThread]) { napi_throw_error(env, nullptr, "Window controls require the main thread."); return nil; }
  void* pointer = nullptr; std::memcpy(&pointer, data, sizeof(pointer));
  NSView* view = (__bridge NSView*)pointer;
  if (!view.window) { napi_throw_error(env, nullptr, "The native view has no window."); return nil; }
  return view.window;
}
static void finalize(napi_env, void* pointer, void*) {
  HCWindowControls* controls = (__bridge_transfer HCWindowControls*)pointer;
  [controls dispose];
}
static napi_value install(napi_env env, napi_callback_info info) {
  size_t count = 1; napi_value args[1] = {}; napi_get_cb_info(env, info, &count, args, nullptr, nullptr);
  NSWindow* window = windowFor(env, args[0]); if (!window) return nullptr;
  HCWindowControls* controls = [[HCWindowControls alloc] initWithWindow:window];
  if (!controls) { napi_throw_error(env, nullptr, "Standard native window buttons are unavailable."); return nullptr; }
  napi_value result;
  napi_create_external(env, (__bridge_retained void*)controls, finalize, nullptr, &result);
  return result;
}
static napi_value dispose(napi_env env, napi_callback_info info) {
  size_t count = 1; napi_value args[1] = {}; void* pointer = nullptr;
  napi_get_cb_info(env, info, &count, args, nullptr, nullptr);
  if (!args[0] || napi_get_value_external(env, args[0], &pointer) != napi_ok) {
    napi_throw_type_error(env, nullptr, "A native window controller is required."); return nullptr;
  }
  [(__bridge HCWindowControls*)pointer dispose];
  napi_value result; napi_get_undefined(env, &result); return result;
}
static napi_value init(napi_env env, napi_value exports) {
  napi_property_descriptor methods[] = {
    {"install", nullptr, install, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"dispose", nullptr, dispose, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, 2, methods); return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
