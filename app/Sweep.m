// Sweep.app: starts the Sweep server, opens its page, and stops it when you quit.
// Being a real app gives it a Dock icon, and lets macOS remember its permissions
// as "Sweep" instead of your terminal. scripts/install-app.js builds it.
#import <Cocoa/Cocoa.h>

@interface Sweep : NSObject <NSApplicationDelegate>
@property NSTask *server;
@property NSPipe *input; // closes if this app dies, which tells the server to stop
@property NSMutableData *output;
@property NSMutableData *errors;
@property NSURL *page;
@property BOOL quitting;
@end

@implementation Sweep

- (void)applicationDidFinishLaunching:(NSNotification *)note {
  NSDictionary *info = NSBundle.mainBundle.infoDictionary;
  // Anything after the app's own name is passed on (e.g. a folder, or --no-open).
  NSArray *extra = [NSProcessInfo.processInfo.arguments subarrayWithRange:NSMakeRange(1, NSProcessInfo.processInfo.arguments.count - 1)];
  self.output = [NSMutableData data];
  self.errors = [NSMutableData data];
  self.input = [NSPipe pipe];
  NSPipe *out = [NSPipe pipe], *err = [NSPipe pipe];
  self.server = [NSTask new];
  self.server.executableURL = [NSURL fileURLWithPath:info[@"SweepNode"]];
  self.server.arguments = [@[ info[@"SweepMain"], @"--app" ] arrayByAddingObjectsFromArray:extra];
  self.server.standardInput = self.input;
  self.server.standardOutput = out;
  self.server.standardError = err;

  __weak Sweep *me = self;
  out.fileHandleForReading.readabilityHandler = ^(NSFileHandle *h) {
    NSData *d = h.availableData;
    if (!d.length) h.readabilityHandler = nil;
    dispatch_async(dispatch_get_main_queue(), ^{ [me received:d]; });
  };
  err.fileHandleForReading.readabilityHandler = ^(NSFileHandle *h) {
    NSData *d = h.availableData;
    if (!d.length) h.readabilityHandler = nil;
    dispatch_async(dispatch_get_main_queue(), ^{ [me.errors appendData:d]; });
  };
  self.server.terminationHandler = ^(NSTask *t) {
    // A moment for the last of its messages to arrive.
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC / 5), dispatch_get_main_queue(), ^{ [me stopped:t.terminationStatus]; });
  };
  NSError *failure = nil;
  if (![self.server launchAndReturnError:&failure]) {
    [self explain:@"Sweep needs Node.js and its project folder. If either has moved, run “npm run install-app” again."];
    self.server = nil;
    [NSApp terminate:nil];
  }
}

// The server's first line of output is the page's address.
- (void)received:(NSData *)data {
  if (self.page) return;
  [self.output appendData:data];
  NSString *text = [[NSString alloc] initWithData:self.output encoding:NSUTF8StringEncoding];
  NSRange end = [text rangeOfString:@"\n"];
  if (!text || end.location == NSNotFound) return;
  self.page = [NSURL URLWithString:[text substringToIndex:end.location]];
  if (![NSProcessInfo.processInfo.arguments containsObject:@"--no-open"]) [self openPage];
}

- (void)openPage {
  if (self.page) [NSWorkspace.sharedWorkspace openURL:self.page];
}

// Opened again while running: show the page rather than start a second server.
- (BOOL)applicationShouldHandleReopen:(NSApplication *)app hasVisibleWindows:(BOOL)visible {
  [self openPage];
  return NO;
}

- (void)stopped:(int)status {
  self.server = nil;
  if (self.quitting) return [NSApp replyToApplicationShouldTerminate:YES];
  if (status != 0) {
    NSString *why = [[NSString alloc] initWithData:self.errors encoding:NSUTF8StringEncoding];
    [self explain:why.length ? why : @"It stopped unexpectedly."];
  }
  [NSApp terminate:nil];
}

- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)app {
  if (!self.server) return NSTerminateNow;
  self.quitting = YES;
  [self.server terminate]; // it finishes and records any move in progress first
  return NSTerminateLater;
}

- (void)explain:(NSString *)why {
  NSAlert *alert = [NSAlert new];
  alert.messageText = @"Sweep couldn’t run";
  alert.informativeText = why;
  [NSApp activateIgnoringOtherApps:YES];
  [alert runModal];
}

@end

int main(void) {
  @autoreleasepool {
    NSApplication *app = NSApplication.sharedApplication;
    app.activationPolicy = NSApplicationActivationPolicyRegular;
    Sweep *sweep = [Sweep new];
    app.delegate = sweep;
    NSMenu *bar = [NSMenu new], *menu = [NSMenu new];
    NSMenuItem *item = [bar addItemWithTitle:@"" action:nil keyEquivalent:@""];
    [[menu addItemWithTitle:@"Show Sweep" action:@selector(openPage) keyEquivalent:@"o"] setTarget:sweep];
    [menu addItem:NSMenuItem.separatorItem];
    [menu addItemWithTitle:@"Quit Sweep" action:@selector(terminate:) keyEquivalent:@"q"];
    item.submenu = menu;
    app.mainMenu = bar;
    [app run];
  }
  return 0;
}
