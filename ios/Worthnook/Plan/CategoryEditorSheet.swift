import SwiftUI
import WorthnookKit

struct CategoryEditorRoute: Identifiable {
    enum Kind {
        case group
        case renameGroup(id: String, name: String)
        case category(groupId: String?)
        case editCategory(id: String, name: String, groupId: String)
    }
    let id = UUID()
    let kind: Kind
}

/// Adds or edits a category group or category. Deleting a category leaves its rows and bills uncategorised.
struct CategoryEditorSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let route: CategoryEditorRoute
    @State private var name = ""
    @State private var groupID = ""
    @State private var isIncome = false
    @State private var saving = false
    @State private var confirmingDelete = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(placeholder, text: $name)
                        .accessibilityIdentifier("categoryEditor.name")
                    switch route.kind {
                    case .group:
                        Toggle("Income group", isOn: $isIncome)
                    case .category, .editCategory:
                        Picker("Group", selection: $groupID) {
                            ForEach(app.editableGroups) { Text($0.name).tag($0.id) }
                        }
                    case .renameGroup:
                        EmptyView()
                    }
                } footer: {
                    if case .group = route.kind {
                        Text("An income group holds money coming in, such as Salary. Every other group holds envelopes you assign to.")
                    }
                }
                .listRowBackground(Tokens.card)
                if let error { Section { Text(error).foregroundStyle(Tokens.destructive) }.listRowBackground(Tokens.card) }
                if deletable {
                    Section {
                        Button(deleteTitle, role: .destructive) { confirmingDelete = true }
                    } footer: {
                        Text(deleteFooter)
                    }
                    .listRowBackground(Tokens.card)
                }
            }
            .scrollContentBackground(.hidden)
            .background { DesignBackdrop() }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }
                        .disabled(saving || trimmed.isEmpty || needsGroup)
                        .accessibilityIdentifier("categoryEditor.save")
                }
            }
            .confirmationDialog(deleteTitle + "?", isPresented: $confirmingDelete, titleVisibility: .visible) {
                Button("Delete", role: .destructive) { Task { await delete() } }
            }
        }
        .presentationDetents([.medium, .large])
        .onAppear(perform: fill)
    }

    private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var needsGroup: Bool {
        switch route.kind {
        case .category, .editCategory: groupID.isEmpty
        case .group, .renameGroup: false
        }
    }
    private var deletable: Bool {
        switch route.kind {
        case .renameGroup, .editCategory: true
        case .group, .category: false
        }
    }
    private var title: String {
        switch route.kind {
        case .group: "New group"
        case .renameGroup: "Edit group"
        case .category: "New category"
        case .editCategory: "Edit category"
        }
    }
    private var placeholder: String {
        switch route.kind {
        case .group, .renameGroup: "Group name, such as Essentials"
        case .category, .editCategory: "Category name, such as Groceries"
        }
    }
    private var deleteTitle: String {
        if case .renameGroup = route.kind { return "Delete group" }
        return "Delete category"
    }
    private var deleteFooter: String {
        if case .renameGroup = route.kind { return "Only an empty group can be deleted; move or delete its categories first." }
        return "Its transactions and bills become uncategorised; its budget, target and payee memory go with it."
    }

    private func fill() {
        switch route.kind {
        case .group: break
        case .renameGroup(_, let current): name = current
        case .category(let group): groupID = group ?? app.editableGroups.first { !$0.isIncome }?.id ?? ""
        case .editCategory(_, let current, let group): name = current; groupID = group
        }
    }

    private func save() async {
        let client = app.client
        let name = trimmed, groupID = groupID, isIncome = isIncome
        await write {
            switch route.kind {
            case .group: _ = try await client.createGroup(CategoryGroupInput(name: name, isIncome: isIncome))
            case .renameGroup(let id, _): _ = try await client.renameGroup(id, name: name)
            case .category: _ = try await client.createCategory(CategoryInput(name: name, groupId: groupID))
            case .editCategory(let id, _, _): _ = try await client.updateCategory(id, CategoryPatch(name: name, groupId: groupID))
            }
        }
    }

    private func delete() async {
        let client = app.client
        await write {
            switch route.kind {
            case .renameGroup(let id, _): try await client.deleteGroup(id)
            case .editCategory(let id, _, _): try await client.deleteCategory(id)
            case .group, .category: break
            }
        }
    }

    private func write(_ action: () async throws -> Void) async {
        guard !saving else { return }
        saving = true
        error = nil
        defer { saving = false }
        do {
            try await action()
            await app.changed()
            dismiss()
        } catch {
            self.error = AppModel.message(for: error)
        }
    }
}
