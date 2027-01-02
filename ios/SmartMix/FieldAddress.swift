// Copyright (c) 2026 anyplan. All Rights Reserved.
// Proprietary and confidential.
//
// 아이폰·아이패드가 맥 현장 화면(HTTP 43200)에 붙을 주소를 다룹니다.
// 핵심 제어는 맥 엔진에 있고, 이 앱은 화면만 엽니다.

import Foundation

enum FieldAddress {
    static let defaultsKey = "smartmix.fieldURL"
    static let defaultPort = 43200
    /// 예전 빌드가 쓰던 현장 번호. 맥 빌드 13부터는 43200으로 바꿉니다.
    static let legacyPort = 8080

    static func savedURL() -> URL? {
        guard let raw = UserDefaults.standard.string(forKey: defaultsKey) else { return nil }
        guard let url = normalize(raw) else { return nil }
        if url.absoluteString != raw {
            save(url)
        }
        return url
    }

    static func save(_ url: URL) {
        UserDefaults.standard.set(url.absoluteString, forKey: defaultsKey)
    }

    /// 사용자가 적은 글자를 현장 화면 주소로 바꿉니다.
    static func normalize(_ raw: String) -> URL? {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return nil }
        if !text.contains("://") {
            text = "http://\(text)"
        }
        guard var parts = URLComponents(string: text), let host = parts.host, !host.isEmpty else {
            return nil
        }
        if parts.scheme?.lowercased() != "http" && parts.scheme?.lowercased() != "https" {
            return nil
        }
        if parts.scheme?.lowercased() == "http" {
            if parts.port == nil || parts.port == legacyPort {
                parts.port = defaultPort
            }
        }
        if parts.path.isEmpty {
            parts.path = "/"
        }
        return parts.url
    }
}
