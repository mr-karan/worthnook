import Foundation

public enum LoadState<T: Sendable>: Sendable {
    case loading
    case loaded(T, fetchedAt: Date, stale: Bool)
    case failed(APIError)

    public var value: T? {
        guard case .loaded(let value, _, _) = self else { return nil }
        return value
    }
    public var failure: APIError? {
        guard case .failed(let error) = self else { return nil }
        return error
    }
    public var staleAt: Date? {
        guard case .loaded(_, let fetchedAt, true) = self else { return nil }
        return fetchedAt
    }

    /// The state a screen already showing `self` moves to: a reload never blanks the figures on screen
    /// (a write empties the cache, so the loader restarts at `.loading`), and a failed reload marks them stale.
    public func replaced(by next: LoadState<T>) -> LoadState<T> {
        guard case .loaded(let value, let fetchedAt, _) = self else { return next }
        switch next {
        case .loading: return self
        case .failed(.unreachable), .failed(.server), .failed(.rateLimited): return .loaded(value, fetchedAt: fetchedAt, stale: true)
        case .failed, .loaded: return next
        }
    }
}

public struct CachedLoader: Sendable {
    let client: APIClient
    public init(client: APIClient) { self.client = client }

    public func load<T: Decodable & Sendable>(path: String, query: [URLQueryItem] = [], showCached: Bool = true,
                                     refresh: @escaping @Sendable () async throws -> T,
                                     update: @escaping @MainActor (LoadState<T>) -> Void) async {
        guard !Task.isCancelled else { return }
        let old = showCached ? await client.cached(T.self, path: path, query: query) : nil
        guard !Task.isCancelled else { return }
        if let old { await update(.loaded(old.value, fetchedAt: old.fetchedAt, stale: false)) }
        else { await update(.loading) }
        do {
            let fresh = try await refresh()
            try Task.checkCancellation()
            await update(.loaded(fresh, fetchedAt: Date(), stale: false))
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled else { return }
            let failure = (error as? APIError) ?? .unreachable
            switch failure {
            // A cached body beside an incompatible server would read as an outage; the server needs an update instead.
            case .signedOut, .storageUnavailable, .incompatibleResponse: await update(.failed(failure))
            default:
                if let old { await update(.loaded(old.value, fetchedAt: old.fetchedAt, stale: true)) }
                else { await update(.failed(failure)) }
            }
        }
    }
}
