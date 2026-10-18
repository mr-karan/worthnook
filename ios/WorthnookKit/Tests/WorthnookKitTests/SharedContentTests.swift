import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers
@testable import WorthnookKit

@Test func sharedTextDropsRepeatsAndCapsAtServerLimit() {
    #expect(SharedContent.joinedText(["Paid 450 at Cafe", " Paid 450 at Cafe ", "", "https://example.com/order"])
        == "Paid 450 at Cafe\nhttps://example.com/order")
    #expect(SharedContent.joinedText(["450 at Cafe", "Paid 450 at Cafe today"]) == "Paid 450 at Cafe today")
    #expect(SharedContent.joinedText([String(repeating: "a", count: 2500)]).count == SharedContent.textLimit)
}

@Test func readerTakesTextLinksAndOneImage() async throws {
    let png = try pngData(width: 40, height: 20)
    let providers = [
        NSItemProvider(item: "Paid 450 at Cafe" as NSString, typeIdentifier: UTType.plainText.identifier),
        NSItemProvider(item: png as NSData, typeIdentifier: UTType.png.identifier),
        NSItemProvider(item: URL(string: "https://example.com/order")! as NSURL, typeIdentifier: UTType.url.identifier),
    ]
    let content = await SharedContent.read(providers, text: ["Paid 450 at Cafe"])
    #expect(content.text == "Paid 450 at Cafe\nhttps://example.com/order")
    #expect(content.imageData == png)
}

@Test func readerReportsNothingForUnsupportedItems() async {
    let content = await SharedContent.read([NSItemProvider(item: Data([1, 2]) as NSData, typeIdentifier: UTType.pdf.identifier)])
    #expect(content.isEmpty)
}

@Test func receiptImageIsDownscaledJPEGWithinCap() throws {
    let jpeg = try #require(ReceiptImage.jpeg(from: try pngData(width: 4000, height: 3000)))
    let source = try #require(CGImageSourceCreateWithData(jpeg as CFData, nil))
    #expect(CGImageSourceGetType(source) as String? == UTType.jpeg.identifier)
    let properties = try #require(CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any])
    #expect(properties[kCGImagePropertyPixelWidth] as? Int == ReceiptImage.maxPixelSize)
    #expect(properties[kCGImagePropertyPixelHeight] as? Int == 1200)
    #expect(jpeg.count < ReceiptImage.maxBytes)
    #expect(ReceiptImage.jpeg(from: Data("not an image".utf8)) == nil)
}

@Test func editableMajorRoundTripsExactly() {
    let inr = MoneyFormatter(currencyCode: "INR", minorDigits: 2)
    #expect(inr.editableMajor(-45_000) == "450.00")
    #expect(inr.editableMajor(5) == "0.05")
    #expect(inr.editableMajor(123_456_789) == "1234567.89")
    #expect(inr.minorUnits(fromMajor: inr.editableMajor(84_250)) == 84_250)
    #expect(MoneyFormatter(currencyCode: "JPY", minorDigits: 0).editableMajor(1200) == "1200")
    #expect(MoneyFormatter(currencyCode: "KWD", minorDigits: 3).editableMajor(1_005) == "1.005")
}

private func pngData(width: Int, height: Int) throws -> Data {
    let context = try #require(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                         space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    let image = try #require(context.makeImage())
    let output = NSMutableData()
    let destination = try #require(CGImageDestinationCreateWithData(output, UTType.png.identifier as CFString, 1, nil))
    CGImageDestinationAddImage(destination, image, nil)
    #expect(CGImageDestinationFinalize(destination))
    return output as Data
}
