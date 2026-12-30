---
name: avalonia-aot-guard
description: Enforce .NET 10 NativeAOT zero-reflection JSON, Avalonia 12 compiled bindings, theme token discipline, and UI-thread safety when editing Avalonia desktop code.
---

# Avalonia + NativeAOT Engineering Guardrails

Apply this checklist whenever modifying `.NET 10` + `Avalonia` codebases (such as ZCode Avalonia):

## 1. NativeAOT & Zero-Reflection JSON
- Never call `JsonSerializer.Serialize(obj)` or `JsonSerializer.Deserialize<T>(json)` without a source-generated `JsonTypeInfo<T>` from `[JsonSerializable]` context.
- Register every new DTO, record, array, and dictionary serialized across IPC/HTTP/storage boundaries in the project's `JsonSerializerContext`.
- Avoid reflection-based property scanning, dynamic expression compilation, or runtime codegen.
- Keep `dotnet build -c Release -p:TreatWarningsAsErrors=true` and `dotnet publish -p:PublishAot=true` strictly at **0 warnings** (including `IL2xxx` / `IL3xxx` trim/AOT analyzers).

## 2. Avalonia UI & Theme Hygiene
- Declare `x:DataType="..."` on every `.axaml` root view and `DataTemplate` so compiled bindings catch typos at compile time.
- Never hardcode literal hex colors (`#RRGGBB` / `#AARRGGBB`) inside views; always reference `DynamicResource` theme tokens so Light/Dark mode transitions seamlessly.
- Avoid `<Flyout>` overlays around text editors/inputs to protect CJK IME composition stability.
- Use `[LibraryImport]` instead of legacy `[DllImport]` whenever native interop is genuinely required.

## 3. UI Thread & Resource Safety
- In `ViewModels`, never place `.ConfigureAwait(false)` before mutating `ObservableCollection<T>` or observable properties bound to views.
- Enforce bounded streaming (`HttpCompletionOption.ResponseHeadersRead` + explicit byte cap + timeout) on every outbound HTTP request, and explicitly dispose `HttpClient` / `HttpMessageHandler` / `CancellationTokenSource` instances.
