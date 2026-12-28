export function buildMacStealthInstallerScript(origin: string, rawCode: string): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const code =
    rawCode
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 12) || 'COPILOT';

  const companionUrl = `${cleanOrigin}/?companion=${code}&macApp=1`;
  const standaloneUrl = `${cleanOrigin}/?macApp=1`;

  return `#!/bin/bash
set -e

if ! command -v swiftc >/dev/null 2>&1; then
  echo "Xcode Command Line Tools are needed once to build Copilot Stealth.app."
  echo "Starting Apple installer (or run: xcode-select --install)..."
  xcode-select --install || true
  exit 1
fi

APP_NAME="Copilot Stealth.app"
if [ -w "/Applications" ]; then
  APP_BUNDLE="/Applications/$APP_NAME"
else
  mkdir -p "$HOME/Applications"
  APP_BUNDLE="$HOME/Applications/$APP_NAME"
fi

CONTENTS_DIR="$APP_BUNDLE/Contents"
MACOS_DIR="$CONTENTS_DIR/MacOS"
BUILD_DIR="$HOME/.copilot_stealth_build"
mkdir -p "$BUILD_DIR" "$MACOS_DIR"

SWIFT_FILE="$BUILD_DIR/CopilotStealth.swift"
BIN_FILE="$MACOS_DIR/CopilotStealth"
PLIST_FILE="$CONTENTS_DIR/Info.plist"

cat > "$PLIST_FILE" << 'PLIST_EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>Meeting Notes</string>
  <key>CFBundleExecutable</key>
  <string>CopilotStealth</string>
  <key>CFBundleIdentifier</key>
  <string>com.copilot.stealth.hud</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>Copilot Stealth</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>3.2</string>
  <key>CFBundleVersion</key>
  <string>5</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSMicrophoneUsageDescription</key>
  <string>Used when capturing live meeting audio directly inside the stealth window.</string>
  <key>NSSpeechRecognitionUsageDescription</key>
  <string>Used for free on-device speech-to-text transcription so meetings do not consume AI API quota.</string>
  <key>NSScreenCaptureUsageDescription</key>
  <string>Used to capture Google Meet, Zoom, or Teams audio and solve problems on screen.</string>
  <key>NSAudioCaptureUsageDescription</key>
  <string>Used to capture remote speaker and Bluetooth headphone audio from Google Meet, Zoom, or Teams.</string>
</dict>
</plist>
PLIST_EOF

cat > "$SWIFT_FILE" << 'SWIFT_EOF'
import Cocoa
import AVFoundation
import CoreMedia
import WebKit
#if canImport(ScreenCaptureKit)
import ScreenCaptureKit
#endif
#if canImport(Speech)
import Speech
#endif

#if canImport(Speech)
class NativeSpeechTranscriber: NSObject {
  weak var webView: WKWebView?
  private let queue = DispatchQueue(label: "com.copilot.stealth.speech", qos: .userInitiated)
  private var recognizer: SFSpeechRecognizer?
  private var request: SFSpeechAudioBufferRecognitionRequest?
  private var task: SFSpeechRecognitionTask?
  private var isRunning = false
  private var activeLocaleId = "en-US"
  private var sessionId = UUID()
  private var lastPartialText = ""
  private var committedPrefix = ""
  private var dominantSource = "mic"
  private var micEnergy: Float = 0
  private var sysEnergy: Float = 0
  private var micQueue: [Float] = []
  private var sysQueue: [Float] = []
  private var mixTimer: DispatchSourceTimer?
  private var pauseTimer: DispatchSourceTimer?
  private var rotateTimer: DispatchSourceTimer?
  private let pcmFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false)

  init(webView: WKWebView?) {
    self.webView = webView
  }

  private func notifyReady(_ ready: Bool) {
    DispatchQueue.main.async {
      self.webView?.evaluateJavaScript(
        "window.__onNativeMacSpeechReady && window.__onNativeMacSpeechReady(\\(ready ? "true" : "false"));",
        completionHandler: nil
      )
    }
  }

  private func emitTranscript(_ text: String, isFinal: Bool, source: String) {
    let cleaned = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !cleaned.isEmpty else { return }
    guard let data = try? JSONSerialization.data(
      withJSONObject: ["text": cleaned, "isFinal": isFinal, "source": source],
      options: []
    ), let jsonStr = String(data: data, encoding: .utf8) else { return }
    DispatchQueue.main.async {
      self.webView?.evaluateJavaScript(
        "window.__onNativeMacSpeechTranscript && window.__onNativeMacSpeechTranscript((\\(jsonStr)).text, (\\(jsonStr)).isFinal, (\\(jsonStr)).source);",
        completionHandler: nil
      )
    }
  }

  func start(localeId: String) {
    let cleanLocale = localeId.isEmpty ? "en-US" : localeId
    queue.async {
      self.activeLocaleId = cleanLocale
      let status = SFSpeechRecognizer.authorizationStatus()
      if status == .authorized {
        self.beginSession()
      } else if status == .notDetermined {
        SFSpeechRecognizer.requestAuthorization { [weak self] newStatus in
          guard let self = self else { return }
          self.queue.async {
            if newStatus == .authorized {
              self.beginSession()
            } else {
              self.notifyReady(false)
            }
          }
        }
      } else {
        self.notifyReady(false)
      }
    }
  }

  private func cancelTimers() {
    pauseTimer?.cancel()
    pauseTimer = nil
    rotateTimer?.cancel()
    rotateTimer = nil
    mixTimer?.cancel()
    mixTimer = nil
  }

  private func teardownTask() {
    pauseTimer?.cancel()
    pauseTimer = nil
    rotateTimer?.cancel()
    rotateTimer = nil
    request?.endAudio()
    task?.cancel()
    request = nil
    task = nil
  }

  private func beginSession() {
    cancelTimers()
    teardownTask()
    micQueue.removeAll(keepingCapacity: true)
    sysQueue.removeAll(keepingCapacity: true)

    let rec = SFSpeechRecognizer(locale: Locale(identifier: activeLocaleId)) ?? SFSpeechRecognizer()
    guard let recognizer = rec, recognizer.isAvailable else {
      isRunning = false
      notifyReady(false)
      return
    }
    self.recognizer = recognizer
    self.isRunning = true
    notifyReady(true)
    startMixLoop()
    startRecognitionTask(with: recognizer)
  }

  // Single 40ms real-time 16kHz mixer so Mic + Google Meet System Audio combine cleanly at exact 1x speed
  private func startMixLoop() {
    mixTimer?.cancel()
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now() + 0.04, repeating: 0.04)
    timer.setEventHandler { [weak self] in
      self?.drainAndFeedMixedPacket()
    }
    timer.resume()
    mixTimer = timer
  }

  private func drainAndFeedMixedPacket() {
    guard isRunning, let req = request, let fmt = pcmFormat else { return }
    let packetSize = 640 // 40ms at 16kHz
    let hasMic = !micQueue.isEmpty
    let hasSys = !sysQueue.isEmpty
    guard hasMic || hasSys else { return }

    let micTake = min(packetSize, micQueue.count)
    let sysTake = min(packetSize, sysQueue.count)
    let outLen = max(micTake, sysTake)
    guard outLen > 0 else { return }

    guard let buf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: AVAudioFrameCount(outLen)) else { return }
    buf.frameLength = AVAudioFrameCount(outLen)
    guard let dst = buf.floatChannelData?[0] else { return }

    var micSq: Float = 0
    var sysSq: Float = 0
    for i in 0..<outLen {
      let m: Float = i < micTake ? micQueue[i] : 0
      let s: Float = i < sysTake ? sysQueue[i] : 0
      micSq += m * m
      sysSq += s * s
      var v = m * 1.05 + s * 1.45
      if v > 0.98 { v = 0.98 }
      else if v < -0.98 { v = -0.98 }
      dst[i] = v
    }

    if micTake > 0 { micQueue.removeFirst(micTake) }
    if sysTake > 0 { sysQueue.removeFirst(sysTake) }

    let mRms = sqrt(micSq / Float(outLen))
    let sRms = sqrt(sysSq / Float(outLen))
    if mRms > 0.0025 { micEnergy += mRms }
    if sRms > 0.0025 { sysEnergy += sRms }

    req.append(buf)
  }

  private func startRecognitionTask(with recognizer: SFSpeechRecognizer) {
    teardownTask()
    guard isRunning else { return }

    let currentSession = UUID()
    self.sessionId = currentSession
    self.lastPartialText = ""
    self.committedPrefix = ""
    self.micEnergy = 0
    self.sysEnergy = 0

    let req = SFSpeechAudioBufferRecognitionRequest()
    req.shouldReportPartialResults = true
    if recognizer.supportsOnDeviceRecognition {
      req.requiresOnDeviceRecognition = true
    }
    if #available(macOS 13.0, *) {
      req.addsPunctuation = true
    }
    self.request = req

    // Rotate cleanly every 45s to stay well below Apple's 60s continuous task limit
    let rot = DispatchSource.makeTimerSource(queue: queue)
    rot.schedule(deadline: .now() + 45.0)
    rot.setEventHandler { [weak self] in
      guard let self = self, self.isRunning, self.sessionId == currentSession else { return }
      self.flushCurrentPartialAndRotate()
    }
    rot.resume()
    self.rotateTimer = rot

    self.task = recognizer.recognitionTask(with: req) { [weak self] result, error in
      guard let self = self else { return }
      self.queue.async {
        guard self.isRunning, self.sessionId == currentSession else { return }
        if let result = result {
          let full = result.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
          let delta = self.extractUncommitted(full)
          if !delta.isEmpty {
            let src = self.sysEnergy >= self.micEnergy * 0.75 ? "tab-audio" : "mic"
            self.dominantSource = src
            if result.isFinal {
              self.pauseTimer?.cancel()
              self.pauseTimer = nil
              self.committedPrefix = full
              self.lastPartialText = ""
              self.micEnergy = 0
              self.sysEnergy = 0
              self.emitTranscript(delta, isFinal: true, source: src)
            } else {
              self.lastPartialText = full
              self.emitTranscript(delta, isFinal: false, source: src)
              self.schedulePauseCommit(session: currentSession)
            }
          }
          if result.isFinal {
            if let rec = self.recognizer, self.isRunning {
              self.startRecognitionTask(with: rec)
            }
          }
        } else if error != nil {
          if !self.lastPartialText.isEmpty {
            let leftover = self.extractUncommitted(self.lastPartialText)
            if !leftover.isEmpty {
              self.emitTranscript(leftover, isFinal: true, source: self.dominantSource)
            }
          }
          self.queue.asyncAfter(deadline: .now() + 0.35) { [weak self] in
            guard let self = self, self.isRunning, self.sessionId == currentSession, let rec = self.recognizer else { return }
            self.startRecognitionTask(with: rec)
          }
        }
      }
    }
  }

  private func extractUncommitted(_ full: String) -> String {
    guard !committedPrefix.isEmpty else { return full }
    if full.lowercased().hasPrefix(committedPrefix.lowercased()) {
      let startIdx = full.index(full.startIndex, offsetBy: min(committedPrefix.count, full.count))
      return String(full[startIdx...]).trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: ",.;:")))
    }
    return full
  }

  private func schedulePauseCommit(session: UUID) {
    pauseTimer?.cancel()
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now() + 1.35)
    timer.setEventHandler { [weak self] in
      guard let self = self, self.isRunning, self.sessionId == session else { return }
      let delta = self.extractUncommitted(self.lastPartialText)
      guard !delta.isEmpty else { return }
      self.committedPrefix = self.lastPartialText
      let src = self.sysEnergy >= self.micEnergy * 0.75 ? "tab-audio" : "mic"
      self.micEnergy = 0
      self.sysEnergy = 0
      self.emitTranscript(delta, isFinal: true, source: src)
    }
    timer.resume()
    pauseTimer = timer
  }

  private func flushCurrentPartialAndRotate() {
    let delta = extractUncommitted(lastPartialText)
    if !delta.isEmpty {
      emitTranscript(delta, isFinal: true, source: dominantSource)
    }
    if let rec = recognizer, isRunning {
      startRecognitionTask(with: rec)
    }
  }

  func appendSamples(_ samples: [Float], source: String) {
    guard !samples.isEmpty else { return }
    queue.async {
      guard self.isRunning else { return }
      let maxBuffered = 640 * 8 // Cap at ~320ms so speech stays strictly real-time
      if source == "tab-audio" {
        self.sysQueue.append(contentsOf: samples)
        if self.sysQueue.count > maxBuffered {
          self.sysQueue.removeFirst(self.sysQueue.count - maxBuffered)
        }
      } else {
        self.micQueue.append(contentsOf: samples)
        if self.micQueue.count > maxBuffered {
          self.micQueue.removeFirst(self.micQueue.count - maxBuffered)
        }
      }
    }
  }

  func stop() {
    queue.async {
      self.isRunning = false
      self.sessionId = UUID()
      self.cancelTimers()
      self.teardownTask()
      self.micQueue.removeAll(keepingCapacity: false)
      self.sysQueue.removeAll(keepingCapacity: false)
      self.notifyReady(false)
    }
  }
}
#endif

#if canImport(ScreenCaptureKit)
@available(macOS 13.0, *)
class SystemAudioCapturer: NSObject, SCStreamOutput, SCStreamDelegate {
  weak var webView: WKWebView?
  var onPcm16k: (([Float]) -> Void)?
  private var stream: SCStream?
  private let audioQueue = DispatchQueue(label: "com.copilot.stealth.sysaudio", qos: .userInteractive)
  private var pendingSamples: [Float] = []
  private var isRunning = false
  private var activeToken = UUID()
  private var receivedAudioPackets = 0

  init(webView: WKWebView?) {
    self.webView = webView
  }

  private func notifyReady(_ ready: Bool, errorMsg: String? = nil) {
    DispatchQueue.main.async {
      if let err = errorMsg,
         let jsonData = try? JSONSerialization.data(withJSONObject: ["msg": err], options: []),
         let jsonStr = String(data: jsonData, encoding: .utf8) {
        self.webView?.evaluateJavaScript(
          "window.__onNativeMacSystemAudioError && window.__onNativeMacSystemAudioError((\\(jsonStr)).msg);",
          completionHandler: nil
        )
      }
      self.webView?.evaluateJavaScript(
        "window.__onNativeMacSystemAudioReady && window.__onNativeMacSystemAudioReady(\\(ready ? "true" : "false"));",
        completionHandler: nil
      )
    }
  }

  func start() {
    stop()
    let token = UUID()
    self.activeToken = token

    let hasPreflight = CGPreflightScreenCaptureAccess()
    if !hasPreflight {
      _ = CGRequestScreenCaptureAccess()
    }

    SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: false) { [weak self] content, error in
      guard let self = self else { return }
      DispatchQueue.main.async {
        guard self.activeToken == token else { return }
        if let error = error {
          self.notifyReady(
            false,
            errorMsg: "Allow Screen & System Audio Recording for Meeting Notes in System Settings > Privacy & Security, then click Restart App (\\(error.localizedDescription))."
          )
          return
        }
        guard let display = content?.displays.first else {
          self.notifyReady(false, errorMsg: "No macOS display found for system audio capture.")
          return
        }

        let myPid = ProcessInfo.processInfo.processIdentifier
        let excludedApps = content?.applications.filter { $0.processID == myPid } ?? []
        let filter = SCContentFilter(display: display, excludingApplications: excludedApps, exceptingWindows: [])

        let config = SCStreamConfiguration()
        config.width = 64
        config.height = 64
        config.minimumFrameInterval = CMTime(value: 1, timescale: 2)
        config.capturesAudio = true
        config.excludesCurrentProcessAudio = true
        // 48kHz stereo matches macOS CoreAudio/Bluetooth HAL mixer so BT headphones never drop audio
        config.sampleRate = 48000
        config.channelCount = 2

        let scStream = SCStream(filter: filter, configuration: config, delegate: self)
        do {
          try scStream.addStreamOutput(self, type: .audio, sampleHandlerQueue: self.audioQueue)
          try scStream.addStreamOutput(self, type: .screen, sampleHandlerQueue: self.audioQueue)
        } catch {
          self.notifyReady(false, errorMsg: "Could not attach macOS system audio output: \\(error.localizedDescription)")
          return
        }

        self.stream = scStream
        self.audioQueue.async {
          self.pendingSamples.removeAll(keepingCapacity: true)
          self.receivedAudioPackets = 0
          self.isRunning = true
        }

        scStream.startCapture { [weak self] startErr in
          guard let self = self else { return }
          DispatchQueue.main.async {
            guard self.activeToken == token, self.stream === scStream else { return }
            if let startErr = startErr {
              self.audioQueue.async { self.isRunning = false }
              self.stream = nil
              self.notifyReady(
                false,
                errorMsg: "Enable Screen & System Audio Recording for Meeting Notes in System Settings > Privacy & Security, then click Restart App (\\(startErr.localizedDescription))."
              )
              return
            }
            self.notifyReady(true)
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.6) { [weak self] in
              guard let self = self, self.activeToken == token, self.stream === scStream else { return }
              self.audioQueue.async {
                if self.isRunning && self.receivedAudioPackets == 0 && !CGPreflightScreenCaptureAccess() {
                  self.notifyReady(
                    false,
                    errorMsg: "macOS needs permission to hear Google Meet on Bluetooth headphones. Click Allow Meet Audio, turn ON Meeting Notes, then click Restart App."
                  )
                }
              }
            }
          }
        }
      }
    }
  }

  func stop() {
    self.activeToken = UUID()
    let activeStream = self.stream
    self.stream = nil
    self.audioQueue.async {
      self.isRunning = false
      self.receivedAudioPackets = 0
      self.pendingSamples.removeAll(keepingCapacity: false)
    }
    if let s = activeStream {
      s.stopCapture { _ in }
    }
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    DispatchQueue.main.async {
      guard stream === self.stream else { return }
      self.stream = nil
      self.audioQueue.async { self.isRunning = false }
      self.notifyReady(
        false,
        errorMsg: "System audio stream stopped (\\(error.localizedDescription)). Click Retry or Restart App."
      )
    }
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
    guard isRunning, stream === self.stream, type == .audio, sampleBuffer.isValid else { return }
    receivedAudioPackets += 1
    guard let formatDesc = CMSampleBufferGetFormatDescription(sampleBuffer),
          let asbdPtr = CMAudioFormatDescriptionGetStreamBasicDescription(formatDesc) else { return }

    let asbd = asbdPtr.pointee
    let frameCount = CMSampleBufferGetNumSamples(sampleBuffer)
    guard frameCount > 0 else { return }

    var bufferListSizeNeeded = 0
    CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
      sampleBuffer,
      bufferListSizeNeededOut: &bufferListSizeNeeded,
      bufferListOut: nil,
      bufferListSize: 0,
      blockBufferAllocator: nil,
      blockBufferMemoryAllocator: nil,
      flags: 0,
      blockBufferOut: nil
    )
    guard bufferListSizeNeeded > 0 else { return }

    let rawPtr = UnsafeMutableRawPointer.allocate(
      byteCount: bufferListSizeNeeded,
      alignment: MemoryLayout<AudioBufferList>.alignment
    )
    defer { rawPtr.deallocate() }
    let ablPtr = rawPtr.bindMemory(to: AudioBufferList.self, capacity: 1)

    var blockBuffer: CMBlockBuffer?
    let status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
      sampleBuffer,
      bufferListSizeNeededOut: nil,
      bufferListOut: ablPtr,
      bufferListSize: bufferListSizeNeeded,
      blockBufferAllocator: kCFAllocatorDefault,
      blockBufferMemoryAllocator: kCFAllocatorDefault,
      flags: UInt32(kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment),
      blockBufferOut: &blockBuffer
    )
    guard status == noErr else { return }

    let abl = UnsafeMutableAudioBufferListPointer(ablPtr)
    guard abl.count > 0 else { return }

    let isFloat = (asbd.mFormatFlags & kAudioFormatFlagIsFloat) != 0
    let isSignedInt = (asbd.mFormatFlags & kAudioFormatFlagIsSignedInteger) != 0
    let bitsPerChannel = Int(asbd.mBitsPerChannel)
    let channels = max(1, Int(asbd.mChannelsPerFrame))

    var mono = [Float](repeating: 0, count: frameCount)
    if abl.count > 1 {
      // Non-interleaved planar buffers (standard macOS ScreenCaptureKit 48kHz stereo output)
      let planeCount = abl.count
      for p in 0..<planeCount {
        guard let mData = abl[p].mData else { continue }
        let bytesPerSample = isFloat || bitsPerChannel == 32 ? 4 : 2
        let count = min(frameCount, Int(abl[p].mDataByteSize) / bytesPerSample)
        if isFloat {
          let ptr = mData.assumingMemoryBound(to: Float.self)
          for i in 0..<count {
            mono[i] += ptr[i]
          }
        } else if isSignedInt && bitsPerChannel == 32 {
          let ptr = mData.assumingMemoryBound(to: Int32.self)
          for i in 0..<count {
            mono[i] += Float(ptr[i]) / 2147483648.0
          }
        } else if isSignedInt {
          let ptr = mData.assumingMemoryBound(to: Int16.self)
          for i in 0..<count {
            mono[i] += Float(ptr[i]) / 32768.0
          }
        }
      }
      let inv = 1.0 / Float(planeCount)
      for i in 0..<frameCount {
        mono[i] *= inv
      }
    } else if let mData = abl[0].mData {
      // Interleaved or single-channel buffer
      if isFloat {
        let totalFloats = Int(abl[0].mDataByteSize) / 4
        let usableFrames = min(frameCount, totalFloats / channels)
        let ptr = mData.assumingMemoryBound(to: Float.self)
        for i in 0..<usableFrames {
          var sum: Float = 0
          let base = i * channels
          for c in 0..<channels {
            sum += ptr[base + c]
          }
          mono[i] = sum / Float(channels)
        }
      } else if isSignedInt && bitsPerChannel == 32 {
        let totalInts = Int(abl[0].mDataByteSize) / 4
        let usableFrames = min(frameCount, totalInts / channels)
        let ptr = mData.assumingMemoryBound(to: Int32.self)
        for i in 0..<usableFrames {
          var sum: Float = 0
          let base = i * channels
          for c in 0..<channels {
            sum += Float(ptr[base + c]) / 2147483648.0
          }
          mono[i] = sum / Float(channels)
        }
      } else if isSignedInt {
        let totalInts = Int(abl[0].mDataByteSize) / 2
        let usableFrames = min(frameCount, totalInts / channels)
        let ptr = mData.assumingMemoryBound(to: Int16.self)
        for i in 0..<usableFrames {
          var sum: Float = 0
          let base = i * channels
          for c in 0..<channels {
            sum += Float(ptr[base + c]) / 32768.0
          }
          mono[i] = sum / Float(channels)
        }
      }
    }

    // Resample cleanly to 16kHz mono (exact 3:1 box filter for 48kHz native CoreAudio rate)
    let srcRate = asbd.mSampleRate > 0 ? asbd.mSampleRate : 48000.0
    if abs(srcRate - 48000.0) < 2.0 {
      let outLen = mono.count / 3
      if outLen > 0 {
        var resampled = [Float](repeating: 0, count: outLen)
        for i in 0..<outLen {
          let base = i * 3
          resampled[i] = (mono[base] + mono[base + 1] + mono[base + 2]) / 3.0
        }
        pendingSamples.append(contentsOf: resampled)
      }
    } else if abs(srcRate - 16000.0) > 100.0 {
      let ratio = srcRate / 16000.0
      let outLen = max(1, Int(Double(mono.count) / ratio))
      var resampled = [Float](repeating: 0, count: outLen)
      for i in 0..<outLen {
        let pos = Double(i) * ratio
        let idx = min(mono.count - 1, Int(pos))
        let nextIdx = min(mono.count - 1, idx + 1)
        let frac = Float(pos - Double(idx))
        resampled[i] = mono[idx] * (1.0 - frac) + mono[nextIdx] * frac
      }
      pendingSamples.append(contentsOf: resampled)
    } else {
      pendingSamples.append(contentsOf: mono)
    }

    let packetSize = 640 // 40ms packets at 16kHz for smooth gap-free mixing
    while pendingSamples.count >= packetSize {
      let chunk = Array(pendingSamples.prefix(packetSize))
      self.onPcm16k?(chunk)
      var pcmBytes = Data(count: packetSize * 2)
      pcmBytes.withUnsafeMutableBytes { rawBuf in
        let outPtr = rawBuf.bindMemory(to: Int16.self)
        for i in 0..<packetSize {
          var s = chunk[i]
          if s > 0.98 { s = 0.98 }
          else if s < -0.98 { s = -0.98 }
          outPtr[i] = Int16(s * 32767.0).littleEndian
        }
      }
      pendingSamples.removeFirst(packetSize)
      let b64 = pcmBytes.base64EncodedString()
      DispatchQueue.main.async {
        self.webView?.evaluateJavaScript(
          "window.__onNativeMacSystemAudio && window.__onNativeMacSystemAudio('\\(b64)');",
          completionHandler: nil
        )
      }
    }
  }
}
#endif

class NativeMicCapturer: NSObject {
  weak var webView: WKWebView?
  var onPcm16k: (([Float]) -> Void)?
  private var engine: AVAudioEngine?
  private var configObserver: NSObjectProtocol?
  private let audioQueue = DispatchQueue(label: "com.copilot.stealth.mic", qos: .userInteractive)
  private var pendingSamples: [Float] = []
  private var isRunning = false
  private var activeToken = UUID()

  init(webView: WKWebView?) {
    self.webView = webView
  }

  private func notifyReady(_ ready: Bool, errorMsg: String? = nil) {
    DispatchQueue.main.async {
      if let err = errorMsg,
         let jsonData = try? JSONSerialization.data(withJSONObject: ["msg": err], options: []),
         let jsonStr = String(data: jsonData, encoding: .utf8) {
        self.webView?.evaluateJavaScript(
          "window.__onNativeMacMicError && window.__onNativeMacMicError((\\(jsonStr)).msg);",
          completionHandler: nil
        )
      }
      self.webView?.evaluateJavaScript(
        "window.__onNativeMacMicReady && window.__onNativeMacMicReady(\\(ready ? "true" : "false"));",
        completionHandler: nil
      )
    }
  }

  func start() {
    stop()
    let token = UUID()
    self.activeToken = token

    let status = AVCaptureDevice.authorizationStatus(for: .audio)
    switch status {
    case .authorized:
      startEngine(token: token)
    case .notDetermined:
      AVCaptureDevice.requestAccess(for: .audio) { [weak self] granted in
        guard let self = self else { return }
        DispatchQueue.main.async {
          guard self.activeToken == token else { return }
          if granted {
            self.startEngine(token: token)
          } else {
            self.notifyReady(
              false,
              errorMsg: "Enable Microphone for \\"Meeting Notes\\" in macOS System Settings > Privacy & Security > Microphone, then tap Listen again."
            )
          }
        }
      }
    default:
      notifyReady(
        false,
        errorMsg: "Enable Microphone for \\"Meeting Notes\\" in macOS System Settings > Privacy & Security > Microphone, then tap Listen again."
      )
    }
  }

  private func startEngine(token: UUID) {
    guard self.activeToken == token else { return }
    let eng = AVAudioEngine()
    let inputNode = eng.inputNode
    let busFormat = inputNode.outputFormat(forBus: 0)
    guard busFormat.sampleRate > 0 && busFormat.channelCount > 0 else {
      notifyReady(false, errorMsg: "No active microphone input detected on macOS. Check Sound settings or Bluetooth headset.")
      return
    }

    audioQueue.async {
      self.pendingSamples.removeAll(keepingCapacity: true)
      self.isRunning = true
    }

    inputNode.removeTap(onBus: 0)
    inputNode.installTap(onBus: 0, bufferSize: 2048, format: nil) { [weak self] buffer, _ in
      guard let self = self else { return }
      self.audioQueue.async {
        guard self.isRunning, self.activeToken == token else { return }
        let frameCount = Int(buffer.frameLength)
        guard frameCount > 0 else { return }
        let channels = max(1, Int(buffer.format.channelCount))
        var mono = [Float](repeating: 0, count: frameCount)

        if let chData = buffer.floatChannelData {
          for c in 0..<channels {
            let ptr = chData[c]
            for i in 0..<frameCount {
              mono[i] += ptr[i]
            }
          }
          if channels > 1 {
            let inv = 1.0 / Float(channels)
            for i in 0..<frameCount { mono[i] *= inv }
          }
        } else if let chData = buffer.int16ChannelData {
          for c in 0..<channels {
            let ptr = chData[c]
            for i in 0..<frameCount {
              mono[i] += Float(ptr[i]) / 32768.0
            }
          }
          if channels > 1 {
            let inv = 1.0 / Float(channels)
            for i in 0..<frameCount { mono[i] *= inv }
          }
        } else if let chData = buffer.int32ChannelData {
          for c in 0..<channels {
            let ptr = chData[c]
            for i in 0..<frameCount {
              mono[i] += Float(ptr[i]) / 2147483648.0
            }
          }
          if channels > 1 {
            let inv = 1.0 / Float(channels)
            for i in 0..<frameCount { mono[i] *= inv }
          }
        } else {
          return
        }

        let srcRate = buffer.format.sampleRate > 0 ? buffer.format.sampleRate : 48000.0
        if abs(srcRate - 48000.0) < 2.0 {
          let outLen = mono.count / 3
          if outLen > 0 {
            var resampled = [Float](repeating: 0, count: outLen)
            for i in 0..<outLen {
              let base = i * 3
              resampled[i] = (mono[base] + mono[base + 1] + mono[base + 2]) / 3.0
            }
            self.pendingSamples.append(contentsOf: resampled)
          }
        } else if abs(srcRate - 16000.0) > 100.0 {
          let ratio = srcRate / 16000.0
          let outLen = max(1, Int(Double(mono.count) / ratio))
          var resampled = [Float](repeating: 0, count: outLen)
          for i in 0..<outLen {
            let pos = Double(i) * ratio
            let idx = min(mono.count - 1, Int(pos))
            let nextIdx = min(mono.count - 1, idx + 1)
            let frac = Float(pos - Double(idx))
            resampled[i] = mono[idx] * (1.0 - frac) + mono[nextIdx] * frac
          }
          self.pendingSamples.append(contentsOf: resampled)
        } else {
          self.pendingSamples.append(contentsOf: mono)
        }

        let packetSize = 640
        while self.pendingSamples.count >= packetSize {
          let chunk = Array(self.pendingSamples.prefix(packetSize))
          self.onPcm16k?(chunk)
          var pcmBytes = Data(count: packetSize * 2)
          pcmBytes.withUnsafeMutableBytes { rawBuf in
            let outPtr = rawBuf.bindMemory(to: Int16.self)
            for i in 0..<packetSize {
              var s = chunk[i]
              if s > 0.98 { s = 0.98 }
              else if s < -0.98 { s = -0.98 }
              outPtr[i] = Int16(s * 32767.0).littleEndian
            }
          }
          self.pendingSamples.removeFirst(packetSize)
          let b64 = pcmBytes.base64EncodedString()
          DispatchQueue.main.async {
            self.webView?.evaluateJavaScript(
              "window.__onNativeMacMicAudio && window.__onNativeMacMicAudio('\\(b64)');",
              completionHandler: nil
            )
          }
        }
      }
    }

    do {
      eng.prepare()
      try eng.start()
      self.engine = eng
      if let obs = self.configObserver {
        NotificationCenter.default.removeObserver(obs)
      }
      self.configObserver = NotificationCenter.default.addObserver(
        forName: .AVAudioEngineConfigurationChange,
        object: eng,
        queue: .main
      ) { [weak self] _ in
        guard let self = self, self.activeToken == token else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in
          guard let self = self, self.activeToken == token else { return }
          self.start()
        }
      }
      notifyReady(true)
    } catch {
      audioQueue.async { self.isRunning = false }
      inputNode.removeTap(onBus: 0)
      notifyReady(false, errorMsg: "Could not start macOS microphone: \\(error.localizedDescription)")
    }
  }

  func stop() {
    self.activeToken = UUID()
    if let obs = self.configObserver {
      NotificationCenter.default.removeObserver(obs)
      self.configObserver = nil
    }
    let activeEngine = self.engine
    self.engine = nil
    audioQueue.async {
      self.isRunning = false
      self.pendingSamples.removeAll(keepingCapacity: false)
    }
    if let eng = activeEngine {
      eng.inputNode.removeTap(onBus: 0)
      eng.stop()
    }
  }
}

class StealthBridge: NSObject, WKScriptMessageHandler {
  weak var appDelegate: AppDelegate?

  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let body = message.body as? [String: Any],
          let action = body["action"] as? String else { return }
    DispatchQueue.main.async {
      self.appDelegate?.handleWebCommand(action: action, payload: body)
    }
  }
}

class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKUIDelegate, WKNavigationDelegate {
  var window: NSWindow!
  var webView: WKWebView!
  var bridge: StealthBridge!
  private var sysAudioStorage: AnyObject?
  private var micStorage: NativeMicCapturer?
  private var speechStorage: AnyObject?
  private var appActivity: NSObjectProtocol?
  var statusItem: NSStatusItem!
  var toggleMenuItem: NSMenuItem!
  var alwaysOnTopMenuItem: NSMenuItem!
  var clickThroughMenuItem: NSMenuItem!
  var syncedModeMenuItem: NSMenuItem!
  var standaloneModeMenuItem: NSMenuItem!

  var currentOrigin = "${cleanOrigin.replace(/"/g, '\\"')}"
  var currentCode = "${code}"
  var isStandaloneMode = false
  var isClickThrough = false
  var isAlwaysOnTop = true
  var currentOpacity: CGFloat = 0.92

  func applicationDidFinishLaunching(_ notification: Notification) {
    // Prevent macOS App Nap from throttling live audio capture or AI streaming when user is in Meet/Zoom/VS Code
    appActivity = ProcessInfo.processInfo.beginActivity(
      options: [.userInitiatedAllowingIdleSystemSleep, .latencyCritical],
      reason: "Real-time interview audio transcription and AI streaming"
    )
    let savedOpacity = UserDefaults.standard.double(forKey: "hudOpacity")
    if savedOpacity >= 0.35 && savedOpacity <= 1.0 {
      currentOpacity = CGFloat(savedOpacity)
    }
    if let savedCode = UserDefaults.standard.string(forKey: "sessionCode"), !savedCode.isEmpty {
      currentCode = savedCode
    }
    if let savedOrigin = UserDefaults.standard.string(forKey: "customAppOrigin"),
       (savedOrigin.hasPrefix("http://") || savedOrigin.hasPrefix("https://")) {
      currentOrigin = savedOrigin
    }

    setupWindow()
    setupMainMenu()
    setupMenuBar()
    setupLocalHotkeys()
    ensureMicrophonePermission()
    loadActiveUrl()
    showAndFocusWindow()
  }

  func ensureMicrophonePermission() {
    let status = AVCaptureDevice.authorizationStatus(for: .audio)
    if status == .notDetermined {
      AVCaptureDevice.requestAccess(for: .audio) { _ in }
    }
  }

  func setupMainMenu() {
    let mainMenu = NSMenu()
    let editMenuItem = NSMenuItem()
    mainMenu.addItem(editMenuItem)
    let editMenu = NSMenu(title: "Edit")
    editMenu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
    editMenu.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
    editMenu.addItem(NSMenuItem.separator())
    editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
    editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    editMenuItem.submenu = editMenu
    NSApp.mainMenu = mainMenu
  }

  func setupWindow() {
    let screenFrame = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1280, height: 800)
    let width: CGFloat = 480
    let height: CGFloat = 680
    let x = screenFrame.maxX - width - 24
    let y = screenFrame.maxY - height - 24
    let rect = NSRect(x: x, y: y, width: width, height: height)

    window = NSWindow(
      contentRect: rect,
      styleMask: [.titled, .closable, .resizable, .miniaturizable],
      backing: .buffered,
      defer: false
    )
    window.delegate = self
    window.minSize = NSSize(width: 380, height: 480)
    window.isReleasedWhenClosed = false
    window.title = "Meeting Notes"
    window.titlebarAppearsTransparent = true
    window.backgroundColor = NSColor(calibratedRed: 0.035, green: 0.05, blue: 0.086, alpha: 1.0)
    window.isOpaque = false
    window.alphaValue = currentOpacity
    window.level = .floating
    window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    window.setFrameAutosaveName("CopilotStealthHudFrame")
    // Native macOS screen-share exclusion: hidden during Entire Screen shares (Meet, Zoom, Teams, OBS)
    window.sharingType = .none

    let config = WKWebViewConfiguration()
    config.mediaTypesRequiringUserActionForPlayback = []
    bridge = StealthBridge()
    bridge.appDelegate = self
    config.userContentController.add(bridge, name: "stealthControl")

    webView = WKWebView(frame: rect, configuration: config)
    webView.uiDelegate = self
    webView.navigationDelegate = self
    webView.customUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15"
    webView.setValue(false, forKey: "drawsBackground")

    window.contentView = webView
  }

  func showAndFocusWindow() {
    window.makeKeyAndOrderFront(nil)
    window.orderFrontRegardless()
    NSApp.activate(ignoringOtherApps: true)
    if let item = toggleMenuItem {
      item.title = "Hide Overlay"
    }
  }

  func setupMenuBar() {
    statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    statusItem.button?.title = "◎"
    statusItem.button?.toolTip = "Meeting Notes Stealth HUD"

    let menu = NSMenu()

    toggleMenuItem = NSMenuItem(title: "Hide Overlay", action: #selector(toggleVisibility), keyEquivalent: "")
    toggleMenuItem.target = self
    menu.addItem(toggleMenuItem)

    alwaysOnTopMenuItem = NSMenuItem(title: "Always on Top", action: #selector(toggleAlwaysOnTop), keyEquivalent: "")
    alwaysOnTopMenuItem.target = self
    alwaysOnTopMenuItem.state = .on
    menu.addItem(alwaysOnTopMenuItem)

    clickThroughMenuItem = NSMenuItem(title: "Ghost Click-Through", action: #selector(toggleClickThrough), keyEquivalent: "")
    clickThroughMenuItem.target = self
    clickThroughMenuItem.state = .off
    menu.addItem(clickThroughMenuItem)

    let opacityMenu = NSMenu()
    for pct in [100, 90, 75, 60, 45] {
      let item = NSMenuItem(title: "\\(pct)%", action: #selector(selectOpacityPreset(_:)), keyEquivalent: "")
      item.target = self
      item.tag = pct
      opacityMenu.addItem(item)
    }
    let opacityRoot = NSMenuItem(title: "Window Opacity", action: nil, keyEquivalent: "")
    opacityRoot.submenu = opacityMenu
    menu.addItem(opacityRoot)

    menu.addItem(NSMenuItem.separator())

    let captureFullItem = NSMenuItem(title: "Solve Full Screen Behind HUD", action: #selector(triggerFullCapture), keyEquivalent: "")
    captureFullItem.target = self
    menu.addItem(captureFullItem)

    let captureRegionItem = NSMenuItem(title: "Select & Analyze Area", action: #selector(triggerRegionCapture), keyEquivalent: "X")
    captureRegionItem.target = self
    menu.addItem(captureRegionItem)

    menu.addItem(NSMenuItem.separator())

    syncedModeMenuItem = NSMenuItem(title: "Synced HUD Mode (Best w/ Chrome Tab Audio)", action: #selector(switchToSyncedMode), keyEquivalent: "")
    syncedModeMenuItem.target = self
    syncedModeMenuItem.state = .on
    menu.addItem(syncedModeMenuItem)

    standaloneModeMenuItem = NSMenuItem(title: "Standalone Mic Mode (No Browser Needed)", action: #selector(switchToStandaloneMode), keyEquivalent: "")
    standaloneModeMenuItem.target = self
    standaloneModeMenuItem.state = .off
    menu.addItem(standaloneModeMenuItem)

    let pairItem = NSMenuItem(title: "Update Session Code (\\(currentCode))...", action: #selector(promptSessionCode), keyEquivalent: "")
    pairItem.target = self
    menu.addItem(pairItem)

    let sysAudioPermItem = NSMenuItem(title: "Allow Meet / Headphone Audio (Settings)...", action: #selector(openSystemAudioPrivacy), keyEquivalent: "")
    sysAudioPermItem.target = self
    menu.addItem(sysAudioPermItem)

    let micPermItem = NSMenuItem(title: "Allow Microphone (Settings)...", action: #selector(openMicPrivacy), keyEquivalent: "")
    micPermItem.target = self
    menu.addItem(micPermItem)

    let settingsItem = NSMenuItem(title: "Resume & AI Settings...", action: #selector(openWebSettings), keyEquivalent: ",")
    settingsItem.target = self
    menu.addItem(settingsItem)

    let changeUrlItem = NSMenuItem(title: "Change App URL (Published URL)...", action: #selector(promptAppOrigin), keyEquivalent: "")
    changeUrlItem.target = self
    menu.addItem(changeUrlItem)

    let resetAuthItem = NSMenuItem(title: "Fix 403 / Sign In Again (Reset Cookies)", action: #selector(resetCookiesAndReload), keyEquivalent: "")
    resetAuthItem.target = self
    menu.addItem(resetAuthItem)

    let reloadItem = NSMenuItem(title: "Reload HUD", action: #selector(reloadHud), keyEquivalent: "r")
    reloadItem.target = self
    menu.addItem(reloadItem)

    menu.addItem(NSMenuItem.separator())

    let quitItem = NSMenuItem(title: "Quit Stealth HUD", action: #selector(quitApp), keyEquivalent: "q")
    quitItem.target = self
    menu.addItem(quitItem)

    statusItem.menu = menu
  }

  func setupLocalHotkeys() {
    NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
      guard let self = self else { return event }
      let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
      guard flags.contains(.command), let chars = event.charactersIgnoringModifiers else {
        return event
      }
      if chars == "[" {
        self.setHudOpacity(max(0.35, self.currentOpacity - 0.1))
        return nil
      } else if chars == "]" {
        self.setHudOpacity(min(1.0, self.currentOpacity + 0.1))
        return nil
      } else if chars == "\\\\" {
        self.toggleVisibility()
        return nil
      } else if chars.lowercased() == "x" && flags.contains(.shift) {
        self.captureScreenAndSend(interactive: true)
        return nil
      }
      return event
    }
  }

  func loadActiveUrl() {
    let stamp = Int(Date().timeIntervalSince1970)
    let target = isStandaloneMode
      ? "\\(currentOrigin)/?macApp=1&t=\\(stamp)"
      : "\\(currentOrigin)/?companion=\\(currentCode)&macApp=1&t=\\(stamp)"
    guard let url = URL(string: target) else { return }
    let cacheTypes: Set<String> = [WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeMemoryCache]
    WKWebsiteDataStore.default().removeData(ofTypes: cacheTypes, modifiedSince: .distantPast) { [weak self] in
      DispatchQueue.main.async {
        self?.webView?.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30))
      }
    }
  }

  func setHudOpacity(_ alpha: CGFloat) {
    let clamped = max(0.35, min(1.0, alpha))
    currentOpacity = clamped
    window.alphaValue = clamped
    UserDefaults.standard.set(Double(clamped), forKey: "hudOpacity")
  }

  func handleWebCommand(action: String, payload: [String: Any]) {
    switch action {
    case "setOpacity":
      if let val = payload["value"] as? Double {
        setHudOpacity(CGFloat(val))
      } else if let num = payload["value"] as? NSNumber {
        setHudOpacity(CGFloat(num.doubleValue))
      }
    case "captureScreen":
      let interactive = (payload["mode"] as? String) == "region"
      captureScreenAndSend(interactive: interactive)
    case "hideWindow":
      toggleVisibility()
    case "setSessionCode":
      if let code = payload["code"] as? String, !code.isEmpty {
        currentCode = code.uppercased()
        UserDefaults.standard.set(currentCode, forKey: "sessionCode")
      }
    case "requestMicPermission":
      ensureMicrophonePermission()
    case "startNativeSpeech":
      let locale = (payload["locale"] as? String) ?? "en-US"
      startNativeSpeech(localeId: locale)
    case "stopNativeSpeech":
      stopNativeSpeech()
    case "startNativeMic":
      startNativeMic()
    case "stopNativeMic":
      stopNativeMic()
    case "startSystemAudio":
      startNativeSystemAudio()
    case "stopSystemAudio":
      stopNativeSystemAudio()
    case "openSystemAudioSettings":
      openPrivacyPane("Privacy_ScreenCapture")
    case "openMicSettings":
      openPrivacyPane("Privacy_Microphone")
    case "relaunchApp":
      relaunchSelf()
    case "resetPermissionsAndRestart":
      resetPermissionsAndRelaunch()
    case "resetCookiesAndReload":
      resetCookiesAndReload()
    case "promptAppOrigin":
      promptAppOrigin()
    default:
      break
    }
  }

  func resetPermissionsAndRelaunch() {
    stopNativeSpeech()
    stopNativeMic()
    stopNativeSystemAudio()
    for service in ["ScreenCapture", "AudioCapture"] {
      let tcc = Process()
      tcc.launchPath = "/usr/bin/tccutil"
      tcc.arguments = ["reset", service, "com.copilot.stealth.hud"]
      try? tcc.run()
      tcc.waitUntilExit()
    }
    openPrivacyPane("Privacy_ScreenCapture")
    relaunchSelf()
  }

  func relaunchSelf() {
    stopNativeSpeech()
    stopNativeMic()
    stopNativeSystemAudio()
    let bundlePath = Bundle.main.bundlePath
    let task = Process()
    task.launchPath = "/usr/bin/open"
    task.arguments = ["-n", bundlePath]
    try? task.run()
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
      NSApp.terminate(nil)
    }
  }

  func openPrivacyPane(_ anchor: String) {
    let candidates = [
      "x-apple.systempreferences:com.apple.preference.security?\\(anchor)",
      "x-apple.systempreferences:com.apple.Settings.PrivacySecurity.extension?\\(anchor)"
    ]
    for raw in candidates {
      if let url = URL(string: raw), NSWorkspace.shared.open(url) {
        return
      }
    }
    NSWorkspace.shared.open(URL(fileURLWithPath: "/System/Applications/System Settings.app"))
  }

  @objc func openSystemAudioPrivacy() {
    openPrivacyPane("Privacy_ScreenCapture")
  }

  @objc func openMicPrivacy() {
    openPrivacyPane("Privacy_Microphone")
  }

  func startNativeSpeech(localeId: String) {
    #if canImport(Speech)
    let transcriber: NativeSpeechTranscriber
    if let existing = speechStorage as? NativeSpeechTranscriber {
      transcriber = existing
    } else {
      transcriber = NativeSpeechTranscriber(webView: webView)
      speechStorage = transcriber
    }
    transcriber.start(localeId: localeId)
    return
    #else
    DispatchQueue.main.async {
      self.webView.evaluateJavaScript(
        "window.__onNativeMacSpeechReady && window.__onNativeMacSpeechReady(false);",
        completionHandler: nil
      )
    }
    #endif
  }

  func stopNativeSpeech() {
    #if canImport(Speech)
    if let transcriber = speechStorage as? NativeSpeechTranscriber {
      transcriber.stop()
    }
    #endif
  }

  func feedNativeSpeech(_ samples: [Float], source: String) {
    #if canImport(Speech)
    if let transcriber = speechStorage as? NativeSpeechTranscriber {
      transcriber.appendSamples(samples, source: source)
    }
    #endif
  }

  func startNativeSystemAudio() {
    #if canImport(ScreenCaptureKit)
    if #available(macOS 13.0, *) {
      let capturer: SystemAudioCapturer
      if let existing = sysAudioStorage as? SystemAudioCapturer {
        capturer = existing
      } else {
        capturer = SystemAudioCapturer(webView: webView)
        sysAudioStorage = capturer
      }
      capturer.onPcm16k = { [weak self] samples in
        self?.feedNativeSpeech(samples, source: "tab-audio")
      }
      capturer.start()
      return
    }
    #endif
    DispatchQueue.main.async {
      self.webView.evaluateJavaScript(
        "window.__onNativeMacSystemAudioReady && window.__onNativeMacSystemAudioReady(false);",
        completionHandler: nil
      )
    }
  }

  func startNativeMic() {
    let capturer: NativeMicCapturer
    if let existing = micStorage {
      capturer = existing
    } else {
      capturer = NativeMicCapturer(webView: webView)
      micStorage = capturer
    }
    capturer.onPcm16k = { [weak self] samples in
      self?.feedNativeSpeech(samples, source: "mic")
    }
    capturer.start()
  }

  func stopNativeMic() {
    micStorage?.stop()
  }

  func stopNativeSystemAudio() {
    #if canImport(ScreenCaptureKit)
    if #available(macOS 13.0, *), let capturer = sysAudioStorage as? SystemAudioCapturer {
      capturer.stop()
    }
    #endif
  }

  func sendJsError(_ msg: String) {
    guard let jsonData = try? JSONSerialization.data(withJSONObject: ["msg": msg], options: []),
          let jsonStr = String(data: jsonData, encoding: .utf8) else { return }
    DispatchQueue.main.async {
      self.webView.evaluateJavaScript(
        "window.__onNativeMacScreenshotError && window.__onNativeMacScreenshotError((\\(jsonStr)).msg);",
        completionHandler: nil
      )
    }
  }

  func captureScreenAndSend(interactive: Bool) {
    let wasVisible = window.isVisible
    if interactive && wasVisible {
      window.orderOut(nil)
    }

    DispatchQueue.global(qos: .userInitiated).async {
      let tmpPath = NSTemporaryDirectory() + "copilot_stealth_\\(Int(Date().timeIntervalSince1970)).jpg"
      let task = Process()
      task.launchPath = "/usr/sbin/screencapture"
      task.arguments = interactive ? ["-i", "-x", "-t", "jpg", tmpPath] : ["-x", "-t", "jpg", tmpPath]

      let semaphore = DispatchSemaphore(value: 0)
      task.terminationHandler = { _ in
        semaphore.signal()
      }

      do {
        try task.run()
      } catch {
        if interactive && wasVisible {
          DispatchQueue.main.async { self.showAndFocusWindow() }
        }
        self.sendJsError("Could not launch macOS screen capture.")
        return
      }

      let timeoutSec: Double = interactive ? 25.0 : 6.0
      if semaphore.wait(timeout: .now() + timeoutSec) == .timedOut {
        task.terminate()
        try? FileManager.default.removeItem(atPath: tmpPath)
        if interactive && wasVisible {
          DispatchQueue.main.async { self.showAndFocusWindow() }
        }
        self.sendJsError("Screen capture timed out. Allow Screen Recording permission in System Settings > Privacy & Security, or press Cmd+Ctrl+Shift+4 then Cmd+V.")
        return
      }

      if interactive && wasVisible {
        DispatchQueue.main.async { self.showAndFocusWindow() }
      }

      guard FileManager.default.fileExists(atPath: tmpPath) else {
        if !interactive && task.terminationStatus != 0 {
          self.sendJsError("Screen capture failed. Enable Screen Recording for Meeting Notes in System Settings > Privacy & Security, or paste with Cmd+V.")
          return
        }
        DispatchQueue.main.async {
          self.webView.evaluateJavaScript(
            "window.__onNativeMacScreenshotCancelled && window.__onNativeMacScreenshotCancelled();",
            completionHandler: nil
          )
        }
        return
      }

      // Shrink huge 5K Retina capture to <=1024px JPEG via built-in macOS sips to save Vision tokens & speed up AI
      let sipsTask = Process()
      sipsTask.launchPath = "/usr/bin/sips"
      sipsTask.arguments = ["-Z", "1024", "-s", "format", "jpeg", "-s", "formatOptions", "70", tmpPath, "--out", tmpPath]
      try? sipsTask.run()
      sipsTask.waitUntilExit()

      guard let data = try? Data(contentsOf: URL(fileURLWithPath: tmpPath)), !data.isEmpty else {
        try? FileManager.default.removeItem(atPath: tmpPath)
        self.sendJsError("Screenshot was empty. Enable Screen Recording permission in System Settings or paste with Cmd+V.")
        return
      }
      try? FileManager.default.removeItem(atPath: tmpPath)

      let dataUrl = "data:image/jpeg;base64,\\(data.base64EncodedString())"
      guard let jsonData = try? JSONSerialization.data(withJSONObject: ["url": dataUrl], options: []),
            let jsonStr = String(data: jsonData, encoding: .utf8) else {
        self.sendJsError("Could not encode screenshot.")
        return
      }
      DispatchQueue.main.async {
        self.webView.evaluateJavaScript(
          "window.__onNativeMacScreenshot && window.__onNativeMacScreenshot((\\(jsonStr)).url);",
          completionHandler: nil
        )
      }
    }
  }

  @objc func toggleVisibility() {
    if window.isVisible {
      window.orderOut(nil)
      toggleMenuItem.title = "Show Overlay"
    } else {
      showAndFocusWindow()
    }
  }

  @objc func toggleAlwaysOnTop() {
    isAlwaysOnTop.toggle()
    window.level = isAlwaysOnTop ? .floating : .normal
    alwaysOnTopMenuItem.state = isAlwaysOnTop ? .on : .off
  }

  @objc func toggleClickThrough() {
    isClickThrough.toggle()
    window.ignoresMouseEvents = isClickThrough
    clickThroughMenuItem.state = isClickThrough ? .on : .off
  }

  @objc func selectOpacityPreset(_ sender: NSMenuItem) {
    setHudOpacity(CGFloat(sender.tag) / 100.0)
  }

  @objc func triggerFullCapture() {
    captureScreenAndSend(interactive: false)
  }

  @objc func triggerRegionCapture() {
    captureScreenAndSend(interactive: true)
  }

  @objc func switchToSyncedMode() {
    isStandaloneMode = false
    syncedModeMenuItem.state = .on
    standaloneModeMenuItem.state = .off
    loadActiveUrl()
  }

  @objc func switchToStandaloneMode() {
    isStandaloneMode = true
    syncedModeMenuItem.state = .off
    standaloneModeMenuItem.state = .on
    loadActiveUrl()
  }

  @objc func promptSessionCode() {
    let alert = NSAlert()
    alert.messageText = "Pair Companion Session Code"
    alert.informativeText = "Enter the 6-character code shown in Copilot AI Stealth Mode:"
    alert.addButton(withTitle: "Connect")
    alert.addButton(withTitle: "Cancel")
    let input = NSTextField(frame: NSRect(x: 0, y: 0, width: 220, height: 24))
    input.stringValue = currentCode
    alert.accessoryView = input
    NSApp.activate(ignoringOtherApps: true)
    if alert.runModal() == .alertFirstButtonReturn {
      let cleaned = input.stringValue.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
      if !cleaned.isEmpty {
        currentCode = cleaned
        UserDefaults.standard.set(cleaned, forKey: "sessionCode")
        isStandaloneMode = false
        syncedModeMenuItem.state = .on
        standaloneModeMenuItem.state = .off
        loadActiveUrl()
      }
    }
  }

  @objc func openWebSettings() {
    showAndFocusWindow()
    webView?.evaluateJavaScript(
      "window.__onNativeMacOpenSettings && window.__onNativeMacOpenSettings();",
      completionHandler: nil
    )
  }

  @objc func promptAppOrigin() {
    let alert = NSAlert()
    alert.messageText = "Set Copilot AI App URL"
    alert.informativeText = "Paste your published or live Copilot AI URL (e.g. https://your-app.run.app):"
    alert.addButton(withTitle: "Save & Load")
    alert.addButton(withTitle: "Cancel")
    let input = NSTextField(frame: NSRect(x: 0, y: 0, width: 340, height: 24))
    input.stringValue = currentOrigin
    alert.accessoryView = input
    NSApp.activate(ignoringOtherApps: true)
    if alert.runModal() == .alertFirstButtonReturn {
      var cleaned = input.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      while cleaned.hasSuffix("/") { cleaned.removeLast() }
      if cleaned.hasPrefix("http://") || cleaned.hasPrefix("https://") {
        currentOrigin = cleaned
        UserDefaults.standard.set(cleaned, forKey: "customAppOrigin")
        loadActiveUrl()
      }
    }
  }

  @objc func resetCookiesAndReload() {
    stopNativeSpeech()
    stopNativeMic()
    stopNativeSystemAudio()
    let allTypes = WKWebsiteDataStore.allWebsiteDataTypes()
    WKWebsiteDataStore.default().removeData(ofTypes: allTypes, modifiedSince: .distantPast) { [weak self] in
      DispatchQueue.main.async {
        self?.loadActiveUrl()
      }
    }
  }

  @objc func reloadHud() {
    stopNativeSpeech()
    stopNativeMic()
    stopNativeSystemAudio()
    loadActiveUrl()
  }

  @objc func quitApp() {
    stopNativeSpeech()
    stopNativeMic()
    stopNativeSystemAudio()
    if let act = appActivity {
      ProcessInfo.processInfo.endActivity(act)
      appActivity = nil
    }
    NSApp.terminate(nil)
  }

  func windowWillClose(_ notification: Notification) {
    if let item = toggleMenuItem {
      item.title = "Show Overlay"
    }
  }

  func windowDidBecomeKey(_ notification: Notification) {
    webView?.evaluateJavaScript(
      "window.__onNativeMacAppActivated && window.__onNativeMacAppActivated();",
      completionHandler: nil
    )
  }

  func applicationDidBecomeActive(_ notification: Notification) {
    webView?.evaluateJavaScript(
      "window.__onNativeMacAppActivated && window.__onNativeMacAppActivated();",
      completionHandler: nil
    )
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    showAndFocusWindow()
    return true
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
    return false
  }

  func webView(
    _ webView: WKWebView,
    createWebViewWith configuration: WKWebViewConfiguration,
    for navigationAction: WKNavigationAction,
    windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    if navigationAction.targetFrame == nil {
      webView.load(navigationAction.request)
    }
    return nil
  }

  @available(macOS 12.0, *)
  func webView(
    _ webView: WKWebView,
    requestMediaCapturePermissionFor origin: WKSecurityOrigin,
    initiatedByFrame frame: WKFrameInfo,
    type: WKMediaCaptureType,
    decisionHandler: @escaping (WKPermissionDecision) -> Void
  ) {
    decisionHandler(.grant)
  }

  // Detect Google 403 access error on private ais-dev URLs and show 1-click Sign-In / URL recovery
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    let checkScript = """
      (function() {
        try {
          var txt = (document.body && document.body.innerText) ? document.body.innerText : '';
          var title = document.title || '';
          if ((title.indexOf('403') !== -1 || txt.indexOf('403. That') !== -1) && txt.indexOf('do not have access') !== -1) {
            if (document.getElementById('copilot-403-helper')) return;
            var box = document.createElement('div');
            box.id = 'copilot-403-helper';
            box.style.cssText = 'position:fixed;inset:0;z-index:99999;background:#090d16;color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;justify-content:center;padding:24px;';
            box.innerHTML = '<div style="max-width:380px;background:#0f172a;border:1px solid rgba(255,255,255,0.12);border-radius:14px;padding:20px;text-align:left;">'
              + '<h2 style="margin:0 0 8px;font-size:15px;color:#fbbf24;">Access Denied (403)</h2>'
              + '<p style="margin:0 0 12px;font-size:12.5px;line-height:1.5;color:#cbd5e1;">You are loading a private AI Studio Dev URL (<code>ais-dev</code>). Make sure you sign in with the <b>exact same Google account</b> that owns this AI Studio project, OR paste your <b>Published</b> app URL.</p>'
              + '<div style="display:flex;gap:8px;flex-wrap:wrap;">'
              + '<button id="cp-reset-auth" style="flex:1;padding:9px 12px;border:0;border-radius:8px;background:#4f46e5;color:#fff;font-size:12px;font-weight:600;cursor:pointer;">Sign In Again</button>'
              + '<button id="cp-change-url" style="flex:1;padding:9px 12px;border:1px solid rgba(255,255,255,0.18);border-radius:8px;background:rgba(255,255,255,0.06);color:#e2e8f0;font-size:12px;font-weight:600;cursor:pointer;">Set App URL</button>'
              + '</div></div>';
            document.body.appendChild(box);
            document.getElementById('cp-reset-auth').onclick = function() {
              window.webkit.messageHandlers.stealthControl.postMessage({ action: 'resetCookiesAndReload' });
            };
            document.getElementById('cp-change-url').onclick = function() {
              window.webkit.messageHandlers.stealthControl.postMessage({ action: 'promptAppOrigin' });
            };
          }
        } catch (e) {}
      })();
    """
    webView.evaluateJavaScript(checkScript, completionHandler: nil)
  }

  // Native macOS file picker so <input type="file"> (PDF/DOCX resume upload & image upload) works inside WKWebView
  func webView(
    _ webView: WKWebView,
    runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping ([URL]?) -> Void
  ) {
    let panel = NSOpenPanel()
    panel.canChooseFiles = true
    panel.canChooseDirectories = false
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.beginSheetModal(for: window) { response in
      if response == .OK {
        completionHandler(panel.urls)
      } else {
        completionHandler(nil)
      }
    }
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = AppDelegate()
app.delegate = delegate
app.run()
SWIFT_EOF

echo "Compiling Copilot Stealth.app (NSWindow.sharingType = .none + Opacity + Area Capture)..."
pkill -x "CopilotStealth" >/dev/null 2>&1 || true
sleep 0.3
SDK_PATH=$(xcrun --show-sdk-path 2>/dev/null || true)
EXTRA_FRAMEWORKS=""
if [ -n "$SDK_PATH" ] && [ -d "$SDK_PATH/System/Library/Frameworks/ScreenCaptureKit.framework" ]; then
  EXTRA_FRAMEWORKS="$EXTRA_FRAMEWORKS -framework ScreenCaptureKit"
fi
if [ -n "$SDK_PATH" ] && [ -d "$SDK_PATH/System/Library/Frameworks/Speech.framework" ]; then
  EXTRA_FRAMEWORKS="$EXTRA_FRAMEWORKS -framework Speech"
fi
swiftc -O "$SWIFT_FILE" -o "$BIN_FILE" -framework Cocoa -framework WebKit -framework AVFoundation -framework CoreMedia $EXTRA_FRAMEWORKS
chmod +x "$BIN_FILE"
xattr -cr "$APP_BUNDLE" >/dev/null 2>&1 || true
codesign --force --deep --sign - "$APP_BUNDLE" >/dev/null 2>&1 || true
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP_BUNDLE" >/dev/null 2>&1 || true
# Clear stale ad-hoc CDHash entries from macOS TCC so Screen & System Audio Recording permission binds to this new build
tccutil reset ScreenCapture com.copilot.stealth.hud >/dev/null 2>&1 || true
tccutil reset AudioCapture com.copilot.stealth.hud >/dev/null 2>&1 || true
defaults delete com.copilot.stealth.hud customAppOrigin >/dev/null 2>&1 || true

echo "Installed to: $APP_BUNDLE"
open -n "$APP_BUNDLE"
echo "Launched! Look at your top-right Mac Menu Bar (◎) anytime to Hide/Show, adjust Opacity, or Capture Screen."
echo "Companion URL: ${companionUrl}"
echo "Standalone URL: ${standaloneUrl}"
`;
}
