// Copyright (c) 2026 anyplan. All Rights Reserved.
// Proprietary and confidential.
//
// 맥 앱은 앱 안의 현장 엔진을 켜고, 웹 화면(HTTP 8080)을 엽니다.
// 콘솔 제어와 소리 분석은 엔진이 합니다.

import Foundation

final class EngineHost {
    static let fieldURL = URL(string: "http://127.0.0.1:8080/")!
    static let userRecordName = "마지막-엔진기록.txt"
    private var process: Process?
    private(set) var startedByApp = false
    private(set) var lastRecordPath = ""

    func ensureRunning(completion: @escaping (Result<Void, Error>) -> Void) {
        probe(url: Self.fieldURL) { [weak self] alive in
            guard let self else { return }
            if alive {
                completion(.failure(EngineHostError.portBusy))
                return
            }
            do {
                try self.startEngine()
            } catch {
                self.writeStartRecord(result: "시작 실패", process: nil, extra: error.localizedDescription)
                completion(.failure(error))
                return
            }
            self.waitUntilReady(url: Self.fieldURL, attempt: 0, completion: completion)
        }
    }

    func stopIfStartedByApp() {
        guard startedByApp, let process else { return }
        if process.isRunning {
            process.terminate()
            let deadline = Date().addingTimeInterval(5)
            while process.isRunning && Date() < deadline {
                Thread.sleep(forTimeInterval: 0.05)
            }
            if process.isRunning {
                process.interrupt()
                kill(process.processIdentifier, SIGKILL)
            }
        }
        self.process = nil
        startedByApp = false
    }

    private func probe(url: URL, completion: @escaping (Bool) -> Void) {
        var request = URLRequest(url: url)
        request.timeoutInterval = 1.5
        URLSession.shared.dataTask(with: request) { _, response, _ in
            let ok = (response as? HTTPURLResponse).map { (200..<500).contains($0.statusCode) } ?? false
            DispatchQueue.main.async { completion(ok) }
        }.resume()
    }

    private func waitUntilReady(url: URL, attempt: Int, completion: @escaping (Result<Void, Error>) -> Void) {
        probe(url: url) { [weak self] alive in
            if alive {
                // 엔진이 기록을 파일에 남길 시간을 준 뒤 마지막 기록을 다시 씁니다.
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) {
                    self?.writeStartRecord(result: "켜짐", process: self?.process)
                }
                self?.writeStartRecord(result: "켜짐", process: self?.process)
                completion(.success(()))
                return
            }
            if let process = self?.process, !process.isRunning {
                self?.writeStartRecord(result: "바로 꺼짐", process: process)
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
                    self?.writeStartRecord(result: "바로 꺼짐", process: process)
                }
                completion(.failure(EngineHostError.engineExited))
                return
            }
            if attempt >= 40 {
                self?.writeStartRecord(result: "제시간에 켜지지 않음", process: self?.process)
                completion(.failure(EngineHostError.timeout))
                return
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                self?.waitUntilReady(url: url, attempt: attempt + 1, completion: completion)
            }
        }
    }

    private func startEngine() throws {
        guard let resources = Bundle.main.resourceURL else {
            throw EngineHostError.missingBundle
        }
        let engineRoot = resources.appendingPathComponent("engine", isDirectory: true)
        let watchdog = engineRoot.appendingPathComponent("dist/watchdog.js")
        let uiDist = resources.appendingPathComponent("ui/dist", isDirectory: true)
        let node = try bundledNode()
        guard FileManager.default.isReadableFile(atPath: watchdog.path),
              FileManager.default.isReadableFile(atPath: uiDist.appendingPathComponent("index.html").path),
              FileManager.default.isExecutableFile(atPath: node.path) else {
            throw EngineHostError.missingBundle
        }

        let data = try dataDirectory()
        let process = Process()
        process.executableURL = node
        process.arguments = [watchdog.path]
        process.currentDirectoryURL = engineRoot
        var env = ProcessInfo.processInfo.environment
        env["SMART_MIX_DATA"] = data.path
        env["SMART_MIX_UI_DIST"] = uiDist.path
        env["CONSOLE_HUB_NO_OPEN"] = "1"
        process.environment = env
        let log = data.appendingPathComponent("logs/app-engine.log")
        try FileManager.default.createDirectory(at: log.deletingLastPathComponent(), withIntermediateDirectories: true)
        if !FileManager.default.fileExists(atPath: log.path) {
            FileManager.default.createFile(atPath: log.path, contents: nil)
        }
        let handle = try FileHandle(forWritingTo: log)
        try handle.seekToEnd()
        process.standardOutput = handle
        process.standardError = handle
        try process.run()
        self.process = process
        startedByApp = true
        writeStartRecord(result: "시작함", process: process)
    }

    private func bundledNode() throws -> URL {
        let node = Bundle.main.bundleURL
            .appendingPathComponent("Contents/Helpers/SmartMixEngine.app/Contents/MacOS/SmartMixEngine")
        if FileManager.default.isExecutableFile(atPath: node.path) {
            return node
        }
        throw EngineHostError.missingBundle
    }

    private func dataDirectory() throws -> URL {
        let base = try FileManager.default.url(
            for: .applicationSupportDirectory,
            in: .userDomainMask,
            appropriateFor: nil,
            create: true
        )
        let data = base.appendingPathComponent("SmartMix", isDirectory: true)
        try FileManager.default.createDirectory(at: data, withIntermediateDirectories: true)
        return data
    }

    /// 아이맥에서 사용자가 찾아 보낼 수 있게, 마지막 시작 결과를 한 파일에 남깁니다.
    private func writeStartRecord(result: String, process: Process?, extra: String = "") {
        do {
            let data = try dataDirectory()
            let logs = data.appendingPathComponent("logs", isDirectory: true)
            try FileManager.default.createDirectory(at: logs, withIntermediateDirectories: true)
            let record = logs.appendingPathComponent(Self.userRecordName)
            lastRecordPath = record.path
            var lines: [String] = []
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "ko_KR")
            formatter.timeZone = TimeZone(identifier: "Asia/Seoul")
            formatter.dateFormat = "yyyy-MM-dd HH:mm:ss 'KST'"
            let stamp = formatter.string(from: Date())
            lines.append("시각: \(stamp)")
            lines.append("결과: \(result)")
            lines.append("빌드: \(Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "모름")")
            lines.append("맥 종류: \(machineKind())")
            lines.append("macOS: \(ProcessInfo.processInfo.operatingSystemVersionString)")
            if let process {
                lines.append("엔진 프로세스: \(process.isRunning ? "켜져 있음" : "꺼짐")")
                if !process.isRunning {
                    lines.append("종료 코드: \(process.terminationStatus)")
                    lines.append("종료 이유: \(process.terminationReason == .uncaughtSignal ? "신호" : "스스로 종료")")
                }
            }
            if !extra.isEmpty {
                lines.append("설명: \(extra)")
            }
            lines.append("기록 위치: \(record.path)")
            lines.append("")
            lines.append("엔진 기록 끝부분:")
            lines.append(tail(of: logs.appendingPathComponent("app-engine.log"), limit: 3500))
            try lines.joined(separator: "\n").write(to: record, atomically: true, encoding: .utf8)
        } catch {
            // 기록을 못 남겨도 앱 안내는 계속합니다
        }
    }

    private func machineKind() -> String {
        var system = utsname()
        uname(&system)
        let machine = withUnsafePointer(to: &system.machine) {
            $0.withMemoryRebound(to: CChar.self, capacity: 1) { String(cString: $0) }
        }
        return machine.isEmpty ? "모름" : machine
    }

    private func tail(of url: URL, limit: Int) -> String {
        guard let data = try? Data(contentsOf: url), !data.isEmpty else {
            return FileManager.default.fileExists(atPath: url.path)
                ? "(엔진 기록이 비어 있습니다)"
                : "(엔진 기록이 아직 없습니다)"
        }
        let slice = data.suffix(limit)
        let text = String(decoding: slice, as: UTF8.self)
        return text.isEmpty ? "(엔진 기록을 읽지 못했습니다)" : text
    }
}

enum EngineHostError: LocalizedError {
    case missingBundle
    case portBusy
    case engineExited
    case timeout

    var errorDescription: String? {
        switch self {
        case .missingBundle:
            return "앱 안의 현장 엔진을 찾지 못했습니다. Smart Mix를 다시 설치해 주세요."
        case .portBusy:
            return "현장 화면 포트가 이미 사용 중입니다. 다른 Smart Mix나 현장 엔진을 끈 뒤 다시 열어 주세요."
        case .engineExited:
            return "앱 안의 현장 엔진이 바로 꺼졌습니다."
        case .timeout:
            return "현장 엔진이 제시간에 켜지지 않았습니다."
        }
    }
}
