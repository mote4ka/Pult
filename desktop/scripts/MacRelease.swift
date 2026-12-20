// Read public GitHub release metadata only. Never evaluate release notes,
// download links or scripts supplied by a release.
import Foundation

struct Release: Decodable {
    struct Asset: Decodable {
        let name: String
        let digest: String?
        let state: String
    }
    let tag_name: String
    let draft: Bool
    let assets: [Asset]
}

func fail(_ reason: String) -> Never {
    FileHandle.standardError.write(Data(("error: Пульт. " + reason + "\n").utf8))
    exit(1)
}

let data = FileHandle.standardInput.readDataToEndOfFile()
guard let releases = try? JSONDecoder().decode([Release].self, from: data) else {
    fail("Не удалось прочитать список выпусков GitHub.")
}

let pattern = #"^mac-[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}-beta\.[0-9]{1,12}$"#
let candidates = releases.filter {
    !$0.draft && $0.tag_name.range(of: pattern, options: .regularExpression) != nil
}
guard let latest = candidates.max(by: {
    $0.tag_name.compare($1.tag_name, options: .numeric) == .orderedAscending
}) else {
    fail("Не найден выпуск для Mac с Apple Silicon.")
}
let archives = latest.assets.filter { $0.name == "Pult-macOS.zip" }
guard archives.count == 1, archives[0].state == "uploaded",
      let digest = archives[0].digest,
      digest.range(of: #"^sha256:[0-9a-f]{64}$"#, options: .regularExpression) != nil else {
    fail("В последнем выпуске нет готового ZIP с SHA-256. Повторите проверку позже.")
}
print(latest.tag_name, digest.dropFirst(7))
