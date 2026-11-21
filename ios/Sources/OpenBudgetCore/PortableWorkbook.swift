import Foundation
#if canImport(FoundationXML)
import FoundationXML
#endif
import zlib

struct WorkbookTable {
    let name: String
    let rows: [[String]]
    let dateSystem: ExcelDateSystem?
}

enum PortableWorkbook {
    private static let spreadsheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    private static let office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    private static let package = "http://schemas.openxmlformats.org/package/2006/relationships"

    static func read(_ data: Data) throws -> [WorkbookTable] {
        let files = try WorkbookZIP.read(data)
        guard let workbook = files["xl/workbook.xml"],
              let relationships = files["xl/_rels/workbook.xml.rels"] else { throw BudgetFileError.invalidWorkbook }
        var locations: [String: String] = [:]
        try WorkbookXML.read(relationships, start: { name, attributes in
            guard name == "Relationship",
                  attributes["Type"]?.hasSuffix("/worksheet") == true,
                  attributes["TargetMode"]?.lowercased() != "external"
            else { return }
            guard let target = attributes["Target"], let id = attributes["Id"], locations[id] == nil else {
                throw BudgetFileError.invalidWorkbook
            }
            let path = target.hasPrefix("/") ? String(target.dropFirst()) : "xl/" + target
            guard path.hasPrefix("xl/worksheets/"), WorkbookZIP.validName(path) else { throw BudgetFileError.invalidWorkbook }
            locations[id] = path
        })

        var worksheets: [(name: String, id: String)] = []
        var dateSystem = ExcelDateSystem.standard
        try WorkbookXML.read(workbook, start: { name, attributes in
            if name == "workbookPr", ["1", "true"].contains(attributes["date1904"]?.lowercased() ?? "") {
                dateSystem = .beginning1904
            } else if name == "sheet" {
                guard let title = attributes["name"], !title.isEmpty,
                      let id = attributes.first(where: { WorkbookXML.name($0.key) == "id" })?.value
                else { throw BudgetFileError.invalidWorkbook }
                worksheets.append((title, id))
            }
        })
        guard !worksheets.isEmpty, Set(worksheets.map(\.id)).count == worksheets.count,
              worksheets.count <= WorkbookZIP.entryLimit else { throw BudgetFileError.invalidWorkbook }

        let strings = try files["xl/sharedStrings.xml"].map(sharedStrings) ?? []
        return try worksheets.map { sheet in
            guard let path = locations[sheet.id], let contents = files[path] else { throw BudgetFileError.invalidWorkbook }
            return WorkbookTable(name: sheet.name, rows: try worksheet(contents, strings: strings), dateSystem: dateSystem)
        }
    }

    private static func sharedStrings(_ data: Data) throws -> [String] {
        var strings: [String] = []
        var value = ""
        var capture = false
        var insideItem = false
        var phonetic = false
        try WorkbookXML.read(data, start: { name, _ in
            switch name {
            case "si": insideItem = true; value = ""
            case "rPh": phonetic = true
            case "t": capture = insideItem && !phonetic
            default: break
            }
        }, text: { text in
            if capture { value.append(text) }
        }, end: { name in
            switch name {
            case "t": capture = false
            case "rPh": phonetic = false
            case "si":
                insideItem = false
                guard strings.count < (BudgetFiles.rowLimit + 1) * BudgetFiles.columnLimit else {
                    throw BudgetFileError.tooManyRows
                }
                strings.append(value)
            default: break
            }
        })
        return strings
    }

    private static func worksheet(_ data: Data, strings: [String]) throws -> [[String]] {
        var rows: [[String]] = []
        var cells: [String] = []
        var used: Set<Int> = []
        var value = ""
        var columnIndex: Int?
        var type = ""
        var insideRows = false
        var insideRow = false
        var capture = false
        var phonetic = false

        try WorkbookXML.read(data, start: { name, attributes in
            switch name {
            case "sheetData": insideRows = true
            case "row" where insideRows:
                insideRow = true
                cells = []
                used = []
            case "c" where insideRow:
                let index = try attributes["r"].map(column) ?? cells.count
                guard index < BudgetFiles.columnLimit else { throw BudgetFileError.tooManyColumns }
                guard used.insert(index).inserted else { throw BudgetFileError.invalidWorkbook }
                columnIndex = index
                type = attributes["t"] ?? ""
                value = ""
            case "f" where columnIndex != nil: throw BudgetFileError.workbookFormula
            case "rPh": phonetic = true
            case "v", "t": capture = columnIndex != nil && !phonetic
            default: break
            }
        }, text: { found in
            if capture { value.append(found) }
        }, end: { name in
            switch name {
            case "v", "t": capture = false
            case "rPh": phonetic = false
            case "c":
                guard let index = columnIndex else { return }
                if type == "s" {
                    guard let stringIndex = Int(value.trimmingCharacters(in: .whitespacesAndNewlines)),
                          strings.indices.contains(stringIndex) else { throw BudgetFileError.invalidWorkbook }
                    value = strings[stringIndex]
                }
                if cells.count <= index { cells.append(contentsOf: repeatElement("", count: index + 1 - cells.count)) }
                cells[index] = value
                columnIndex = nil
            case "row" where insideRows:
                insideRow = false
                guard cells.contains(where: { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) else { return }
                guard rows.count <= BudgetFiles.rowLimit else { throw BudgetFileError.tooManyRows }
                rows.append(cells)
            case "sheetData": insideRows = false
            default: break
            }
        })
        return rows
    }

    private static func column(_ address: String) throws -> Int {
        let letters = address.utf8.prefix(while: { (65...90).contains($0) })
        let row = address.utf8.dropFirst(letters.count)
        guard !letters.isEmpty, !row.isEmpty, row.first != 48, row.allSatisfy({ (48...57).contains($0) }) else {
            throw BudgetFileError.invalidWorkbook
        }
        var position = 0
        for letter in letters {
            guard position < BudgetFiles.columnLimit else { throw BudgetFileError.tooManyColumns }
            position = position * 26 + Int(letter - 64)
        }
        return position - 1
    }

    static func write(_ rows: [[String]]) throws -> Data {
        var worksheet = Data("<worksheet xmlns=\"\(spreadsheet)\"><sheetData>".utf8)
        for (index, row) in rows.enumerated() {
            var xml = "<row r=\"\(index + 1)\">"
            for value in row {
                let text = try xmlText(value)
                xml += "<c t=\"inlineStr\"><is><t xml:space=\"preserve\">\(text)</t></is></c>"
            }
            xml += "</row>"
            worksheet.append(contentsOf: xml.utf8)
            guard worksheet.count <= BudgetFiles.expandedLimit else { throw BudgetFileError.tooLarge }
        }
        worksheet.append(contentsOf: "</sheetData></worksheet>".utf8)
        let files: [(String, Data)] = [
            ("[Content_Types].xml", Data("""
                <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
                <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
                <Default Extension="xml" ContentType="application/xml"/>
                <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
                <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
                </Types>
                """.utf8)),
            ("_rels/.rels", Data("""
                <Relationships xmlns="\(package)">
                <Relationship Id="rId1" Type="\(office)/officeDocument" Target="xl/workbook.xml"/>
                </Relationships>
                """.utf8)),
            ("xl/workbook.xml", Data("""
                <workbook xmlns="\(spreadsheet)" xmlns:r="\(office)">
                <sheets><sheet name="Transactions" sheetId="1" r:id="rId1"/></sheets>
                </workbook>
                """.utf8)),
            ("xl/_rels/workbook.xml.rels", Data("""
                <Relationships xmlns="\(package)">
                <Relationship Id="rId1" Type="\(office)/worksheet" Target="worksheets/sheet1.xml"/>
                </Relationships>
                """.utf8)),
            ("xl/worksheets/sheet1.xml", worksheet),
        ]
        return try WorkbookZIP.write(files)
    }

    private static func xmlText(_ value: String) throws -> String {
        guard value.utf16.count <= 32767, value.unicodeScalars.allSatisfy({ scalar in
            let code = scalar.value
            return code == 9 || code == 10 || code == 13 || (0x20...0xD7FF).contains(code)
                || (0xE000...0xFFFD).contains(code) || (0x10000...0x10FFFF).contains(code)
        }) else { throw BudgetFileError.invalidText }
        return value.replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
    }
}

private final class WorkbookXML: NSObject, XMLParserDelegate {
    private typealias Start = (String, [String: String]) throws -> Void
    private typealias Text = (String) -> Void
    private typealias End = (String) throws -> Void

    private let start: Start
    private let text: Text
    private let end: End
    private var failure: Error?

    private init(start: @escaping Start, text: @escaping Text, end: @escaping End) {
        self.start = start
        self.text = text
        self.end = end
    }

    static func name(_ value: String) -> String { String(value.split(separator: ":").last ?? "") }

    static func read(
        _ data: Data, start: @escaping (String, [String: String]) throws -> Void,
        text: @escaping (String) -> Void = { _ in }, end: @escaping (String) throws -> Void = { _ in }
    ) throws {
        // OOXML uses UTF-8. Excluding NULs and declarations also blocks UTF-16 obfuscation
        // and any internal or external DTD before the parser can expand entities.
        guard !data.contains(0), data.range(of: Data("<!DOCTYPE".utf8)) == nil,
              data.range(of: Data("<!ENTITY".utf8)) == nil else { throw BudgetFileError.invalidWorkbook }
        let preface = String(decoding: data.prefix(256), as: UTF8.self).drop(while: { $0 == "\u{FEFF}" })
        if preface.hasPrefix("<?xml"), preface.dropFirst(5).first?.isWhitespace == true {
            guard let end = preface.range(of: "?>") else { throw BudgetFileError.invalidWorkbook }
            let header = String(preface[..<end.lowerBound])
            if header.contains("encoding"), header.range(of: #"encoding\s*=\s*(['"])[Uu][Tt][Ff]-8\1"#,
                                                         options: .regularExpression) == nil {
                throw BudgetFileError.invalidWorkbook
            }
        }
        let reader = WorkbookXML(start: start, text: text, end: end)
        let parser = XMLParser(data: data)
        parser.delegate = reader
        parser.shouldResolveExternalEntities = false
        let parsed = parser.parse()
        if let failure = reader.failure { throw failure }
        guard parsed, parser.parserError == nil else { throw BudgetFileError.invalidWorkbook }
    }

    func parser(_ parser: XMLParser, didStartElement elementName: String, namespaceURI: String?,
                qualifiedName qName: String?, attributes attributeDict: [String: String]) {
        do { try start(Self.name(elementName), attributeDict) }
        catch { failure = error; parser.abortParsing() }
    }

    func parser(_ parser: XMLParser, foundCharacters string: String) { text(string) }

    func parser(_ parser: XMLParser, foundCDATA CDATABlock: Data) {
        if let value = String(data: CDATABlock, encoding: .utf8) { text(value) }
    }

    func parser(_ parser: XMLParser, didEndElement elementName: String, namespaceURI: String?, qualifiedName qName: String?) {
        do { try end(Self.name(elementName)) }
        catch { failure = error; parser.abortParsing() }
    }
}

enum WorkbookZIP {
    static let entryLimit = 256
    private static let localHeader: UInt32 = 0x04034b50
    private static let centralHeader: UInt32 = 0x02014b50
    private static let endHeader: UInt32 = 0x06054b50

    static func validName(_ name: String) -> Bool {
        !name.isEmpty && !name.hasPrefix("/") && !name.contains("\\") && !name.utf8.contains(0)
            && !name.contains("//") && name.split(separator: "/").allSatisfy { $0 != "." && $0 != ".." }
    }

    static func read(_ data: Data) throws -> [String: Data] {
        let bytes = Array(data)
        guard bytes.count >= 22,
              let end = stride(from: bytes.count - 22, through: max(0, bytes.count - 65557), by: -1).first(where: {
                  u32(bytes, $0) == endHeader && $0 + 22 + u16(bytes, $0 + 20) == bytes.count
              }) else { throw BudgetFileError.invalidWorkbook }
        let count = u16(bytes, end + 10)
        let first = Int(u32(bytes, end + 16))
        let size = Int(u32(bytes, end + 12))
        guard u16(bytes, end + 4) == 0, u16(bytes, end + 6) == 0, u16(bytes, end + 8) == count,
              (1...entryLimit).contains(count), first + size == end else { throw BudgetFileError.invalidWorkbook }

        var result: [String: Data] = [:]
        var expanded = 0
        var offset = first
        for _ in 0..<count {
            guard offset + 46 <= end, u32(bytes, offset) == centralHeader else {
                throw BudgetFileError.invalidWorkbook
            }
            let flags = u16(bytes, offset + 8)
            let method = u16(bytes, offset + 10)
            let crc = u32(bytes, offset + 16)
            let compressed = Int(u32(bytes, offset + 20))
            let uncompressed = Int(u32(bytes, offset + 24))
            let nameLength = u16(bytes, offset + 28)
            let start = Int(u32(bytes, offset + 42))
            let limit = offset + 46 + nameLength + u16(bytes, offset + 30) + u16(bytes, offset + 32)
            guard limit <= end, u16(bytes, offset + 34) == 0, flags & 0x2041 == 0,
                  method == 0 || method == 8,
                  let name = String(bytes: bytes[offset + 46..<(offset + 46 + nameLength)], encoding: .utf8),
                  validName(name), result[name] == nil,
                  start + 30 <= first, u32(bytes, start) == localHeader,
                  u16(bytes, start + 6) == flags, u16(bytes, start + 8) == method,
                  u16(bytes, start + 26) == nameLength else { throw BudgetFileError.invalidWorkbook }

            let source = start + 30 + nameLength + u16(bytes, start + 28)
            guard source + compressed <= first,
                  bytes[(start + 30)..<(start + 30 + nameLength)].elementsEqual(name.utf8)
            else { throw BudgetFileError.invalidWorkbook }
            guard uncompressed <= BudgetFiles.expandedLimit - expanded else { throw BudgetFileError.tooLarge }
            expanded += uncompressed

            var packed = Array(bytes[source..<(source + compressed)])
            let unpacked: Data
            if method == 0 {
                guard compressed == uncompressed else { throw BudgetFileError.invalidWorkbook }
                unpacked = Data(packed)
            } else {
                unpacked = try inflateEntry(&packed, expected: uncompressed)
            }
            guard checksum(unpacked) == crc else { throw BudgetFileError.invalidWorkbook }
            result[name] = unpacked
            offset = limit
        }
        guard offset == end else { throw BudgetFileError.invalidWorkbook }
        return result
    }

    static func write(_ files: [(String, Data)]) throws -> Data {
        var archive = Data()
        var directory = Data()
        var expanded = 0
        for (name, contents) in files {
            guard contents.count <= BudgetFiles.expandedLimit - expanded else { throw BudgetFileError.tooLarge }
            expanded += contents.count
            let packed = try deflateEntry(contents)
            let crc = checksum(contents)
            let nameSize = UInt16(name.utf8.count)
            directory.appendLE(centralHeader)
            directory.appendLE(UInt16(20))
            directory.appendLE(UInt16(20))
            directory.appendLE(UInt16(0x800))
            directory.appendLE(UInt16(8))
            directory.appendLE(UInt16(0))
            directory.appendLE(UInt16(0x21))
            directory.appendLE(crc)
            directory.appendLE(UInt32(packed.count))
            directory.appendLE(UInt32(contents.count))
            directory.appendLE(nameSize)
            for _ in 0..<4 { directory.appendLE(UInt16(0)) }
            directory.appendLE(UInt32(0))
            directory.appendLE(UInt32(archive.count))
            directory.append(contentsOf: name.utf8)

            archive.appendLE(localHeader)
            archive.appendLE(UInt16(20))
            archive.appendLE(UInt16(0x800))
            archive.appendLE(UInt16(8))
            archive.appendLE(UInt16(0))
            archive.appendLE(UInt16(0x21))
            archive.appendLE(crc)
            archive.appendLE(UInt32(packed.count))
            archive.appendLE(UInt32(contents.count))
            archive.appendLE(nameSize)
            archive.appendLE(UInt16(0))
            archive.append(contentsOf: name.utf8)
            archive.append(packed)
            guard archive.count + directory.count + 22 <= BudgetFiles.byteLimit else { throw BudgetFileError.tooLarge }
        }
        let directoryOffset = UInt32(archive.count)
        archive.append(directory)
        archive.appendLE(endHeader)
        archive.appendLE(UInt16(0))
        archive.appendLE(UInt16(0))
        archive.appendLE(UInt16(files.count))
        archive.appendLE(UInt16(files.count))
        archive.appendLE(UInt32(directory.count))
        archive.appendLE(directoryOffset)
        archive.appendLE(UInt16(0))
        return archive
    }

    private static func inflateEntry(_ input: inout [UInt8], expected: Int) throws -> Data {
        var stream = z_stream()
        guard inflateInit2_(&stream, -MAX_WBITS, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK else {
            throw BudgetFileError.invalidWorkbook
        }
        defer { inflateEnd(&stream) }
        var output = [UInt8](repeating: 0, count: expected + 1)
        let status = input.withUnsafeMutableBufferPointer { source in
            output.withUnsafeMutableBufferPointer { destination in
                stream.next_in = source.baseAddress
                stream.avail_in = UInt32(source.count)
                stream.next_out = destination.baseAddress
                stream.avail_out = UInt32(destination.count)
                return inflate(&stream, Z_FINISH)
            }
        }
        guard status == Z_STREAM_END, Int(stream.total_out) == expected, Int(stream.total_in) == input.count else {
            throw BudgetFileError.invalidWorkbook
        }
        return Data(output.prefix(expected))
    }

    private static func deflateEntry(_ data: Data) throws -> Data {
        var stream = z_stream()
        guard deflateInit2_(&stream, Z_DEFAULT_COMPRESSION, Z_DEFLATED, -MAX_WBITS, 8, Z_DEFAULT_STRATEGY,
                            ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK else {
            throw BudgetFileError.invalidWorkbook
        }
        defer { deflateEnd(&stream) }
        var input = Array(data)
        var output = [UInt8](repeating: 0, count: Int(deflateBound(&stream, UInt(data.count))))
        let status = input.withUnsafeMutableBufferPointer { source in
            output.withUnsafeMutableBufferPointer { destination in
                stream.next_in = source.baseAddress
                stream.avail_in = UInt32(source.count)
                stream.next_out = destination.baseAddress
                stream.avail_out = UInt32(destination.count)
                return deflate(&stream, Z_FINISH)
            }
        }
        guard status == Z_STREAM_END else { throw BudgetFileError.invalidWorkbook }
        return Data(output.prefix(Int(stream.total_out)))
    }

    private static func checksum(_ data: Data) -> UInt32 {
        data.withUnsafeBytes { bytes in
            UInt32(crc32(0, bytes.bindMemory(to: UInt8.self).baseAddress, UInt32(bytes.count)))
        }
    }

    private static func u16(_ bytes: [UInt8], _ offset: Int) -> Int {
        Int(bytes[offset]) | (Int(bytes[offset + 1]) << 8)
    }

    private static func u32(_ bytes: [UInt8], _ offset: Int) -> UInt32 {
        UInt32(u16(bytes, offset)) | (UInt32(u16(bytes, offset + 2)) << 16)
    }
}

private extension Data {
    mutating func appendLE<T: FixedWidthInteger>(_ number: T) {
        for byte in 0..<MemoryLayout<T>.size {
            append(UInt8(truncatingIfNeeded: number >> (8 * byte)))
        }
    }
}
