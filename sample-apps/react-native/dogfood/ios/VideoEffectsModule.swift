//
//  VideoEffectsModule.swift
//  StreamReactNativeVideoSDKSample
//
//  Created by santhosh vaiyapuri on 11/06/2024.
//
import Foundation
// SPM: WebRTC + ProcessorProvider come from this module (CocoaPods: bridging header)
#if canImport(stream_react_native_webrtc)
import stream_react_native_webrtc
#endif

@objcMembers public class VideoEffectsModuleImpl: NSObject {
  public func registerVideoFilters() {
    ProcessorProvider.addProcessor(GrayScaleVideoFrameProcessor(), forName: "grayscale")
  }
}
