import CoreLocation
import MapKit
import SwiftUI

struct NearbyPayees: View {
    @Environment(\.dismiss) private var dismiss
    @State private var places: [String] = []
    @State private var error: String?
    let select: (String) -> Void

    var body: some View {
        NavigationStack {
            Group {
                if let error {
                    ContentUnavailableView("No nearby places", systemImage: "location.slash", description: Text(error))
                } else if places.isEmpty {
                    ProgressView("Finding nearby places…")
                } else {
                    List(places, id: \.self) { name in
                        Button(name) { select(name); dismiss() }
                    }
                }
            }
            .navigationTitle("Choose payee")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
        .task { await findPlaces() }
    }

    private func findPlaces() async {
        do {
            for try await update in CLLocationUpdate.liveUpdates() {
                if update.authorizationDenied || update.authorizationDeniedGlobally || update.authorizationRestricted {
                    error = "Allow location in Settings or type a payee."
                    return
                }
                if update.locationUnavailable {
                    error = "Couldn’t find your location. Type the payee or try again."
                    return
                }
                guard let here = update.location else { continue }
                try Task.checkCancellation()
                let request = MKLocalPointsOfInterestRequest(center: here.coordinate, radius: 400)
                let response = try await MKLocalSearch(request: request).start()
                var seen = Set<String>()
                places = response.mapItems.sorted { $0.location.distance(from: here) < $1.location.distance(from: here) }
                    .compactMap(\.name).filter { seen.insert($0).inserted }
                if places.isEmpty { error = "Apple Maps found no places within 400 metres. Type the payee instead." }
                return
            }
        } catch {
            self.error = "Couldn’t reach nearby places. Type a payee or try again."
        }
    }
}
