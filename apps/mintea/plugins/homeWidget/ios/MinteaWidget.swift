import SwiftUI
import WidgetKit

private struct Shortcut: Identifiable {
  let id: String
  let label: String
  let symbol: String
  let url: URL

  static let all: [Self] = [
__MINTEA_WIDGET_ACTIONS__
  ]
}

private struct ShortcutEntry: TimelineEntry {
  let date: Date
}

private struct ShortcutProvider: TimelineProvider {
  func placeholder(in context: Context) -> ShortcutEntry {
    ShortcutEntry(date: Date())
  }

  func getSnapshot(in context: Context, completion: @escaping (ShortcutEntry) -> Void) {
    completion(placeholder(in: context))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<ShortcutEntry>) -> Void) {
    completion(Timeline(entries: [placeholder(in: context)], policy: .never))
  }
}

private struct ShortcutWidgetView: View {
  @Environment(\.widgetFamily) private var family
  @Environment(\.widgetRenderingMode) private var renderingMode

  private let panel = Color(red: 23 / 255, green: 34 / 255, blue: 30 / 255)
  private let tile = Color(red: 38 / 255, green: 51 / 255, blue: 46 / 255)
  private let mint = Color(red: 163 / 255, green: 239 / 255, blue: 199 / 255)

  var body: some View {
    if #available(iOS 17.0, *) {
      content.containerBackground(panel, for: .widget)
    } else {
      content.padding(14).background(panel)
    }
  }

  private var content: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 6) {
        Image("MinteaWidgetMark")
          .resizable()
          .frame(width: 20, height: 20)
          .clipShape(RoundedRectangle(cornerRadius: 6))
          .accessibilityHidden(true)
        Text("Mintea").font(.subheadline.weight(.semibold))
      }
      if family == .systemSmall {
        Spacer(minLength: 0)
        // WidgetKit uses one destination for the whole small widget.
        action(Shortcut.all[0], alignment: .leading)
      } else {
        HStack(spacing: 6) {
          ForEach(Shortcut.all) { shortcut in
            Link(destination: shortcut.url) {
              action(shortcut, alignment: .center)
                .padding(6)
                .background(renderingMode == .fullColor ? tile : .clear, in: RoundedRectangle(cornerRadius: 12))
            }
          }
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .foregroundStyle(.white)
    .widgetURL(family == .systemSmall ? Shortcut.all[0].url : nil)
  }

  private func action(_ shortcut: Shortcut, alignment: HorizontalAlignment) -> some View {
    VStack(alignment: alignment, spacing: 5) {
      Image(systemName: shortcut.symbol)
        .font(.system(size: 17, weight: .semibold))
        .foregroundStyle(mint)
        .widgetAccentable()
        .accessibilityHidden(true)
      Text(shortcut.label)
        .font(.footnote.weight(.semibold))
        .multilineTextAlignment(alignment == .leading ? .leading : .center)
        .lineLimit(2, reservesSpace: alignment == .center)
        .minimumScaleFactor(0.75)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: alignment == .leading ? .bottomLeading : .center)
  }
}

@main
struct MinteaWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "MinteaShortcuts", provider: ShortcutProvider()) { _ in
      ShortcutWidgetView()
    }
    .configurationDisplayName("Mintea shortcuts")
    .description("Open Add transaction, Activity, or Bills.")
    .supportedFamilies([.systemSmall, .systemMedium])
  }
}
