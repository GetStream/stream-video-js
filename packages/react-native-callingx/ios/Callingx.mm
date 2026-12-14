#import "CallingxPublic.h"
#import "CallingxImplAPI.h"
#import "CallingxSettingsAPI.h"

// Swift classes, declared through their protocols instead of the generated Swift header (which
// Swift Package Manager builds of this target cannot see); resolved at link time.
@interface CallingxImpl : NSObject <CallingxImplAPI>
@end

@interface CallingxSettings : NSObject <CallingxSettingsAPI>
@end

@interface Callingx ()

// Returns the persisted `skipIncomingPushInForeground` setting.
// Called by VoipPushHandler; not part of the public CallingxPublic.h API.
+ (BOOL)shouldSkipIncomingPushInForeground;

@end

@implementation Callingx

+ (void)reportNewIncomingCall:(NSString *)callId
                       handle:(NSString *)handle
                   handleType:(NSString *)handleType
                     hasVideo:(BOOL)hasVideo
          localizedCallerName:(NSString *_Nullable)localizedCallerName
              supportsHolding:(BOOL)supportsHolding
                 supportsDTMF:(BOOL)supportsDTMF
             supportsGrouping:(BOOL)supportsGrouping
           supportsUngrouping:(BOOL)supportsUngrouping
                      payload:(NSDictionary *_Nullable)payload
        withCompletionHandler:(void (^_Nullable)(void))completion {

  [CallingxImpl reportNewIncomingCallWithCallId:callId
                                         handle:handle
                                     handleType:handleType
                                       hasVideo:hasVideo
                            localizedCallerName:localizedCallerName
                                supportsHolding:supportsHolding
                                   supportsDTMF:supportsDTMF
                               supportsGrouping:supportsGrouping
                             supportsUngrouping:supportsUngrouping
                                        payload:payload
                                     completion:completion
                                        resolve:nil
                                         reject:nil
  ];
}

+ (BOOL)canRegisterCall {
  return [CallingxImpl canRegisterCall];
}

+ (BOOL)hasAnyActiveCall {
  return [CallingxImpl hasAnyActiveCall];
}

+ (BOOL)shouldSkipIncomingPushInForeground {
  return [CallingxSettings getSkipIncomingPushInForeground];
}

// `reason` keeps the int contract; the active backend maps it to `CXCallEndedReason` (CallKit) or `Conversation.EndedReason` (LiveCommunicationKit).
+ (void)endCall:(NSString *)callId reason:(int)reason {
  [CallingxImpl endCall:callId reason:reason];
}

+ (BOOL)handleUserActivity:(NSUserActivity *)userActivity {
  return [CallingxImpl handleUserActivity:userActivity];
}

@end
