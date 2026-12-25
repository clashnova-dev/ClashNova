import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:airport_mobile/main.dart';
import 'package:airport_mobile/pages/settings_page.dart';

void main() {
  testWidgets('显示首页品牌与订阅入口', (tester) async {
    await tester.pumpWidget(const AirportApp());
    expect(find.text('ClashNova'), findsWidgets);
    expect(find.text('订阅'), findsWidgets);
    expect(find.text('连接'), findsWidgets);
  });

  testWidgets('设置行的箭头和开关右缘对齐', (tester) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(const AirportApp());
    await tester.tap(find.byTooltip('设置'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));

    final page = find.byType(SettingsPage);
    Rect row(String label) => tester.getRect(
          find.descendant(of: page, matching: find.text(label)),
        );
    // 网络、关于和同组其它行共用一条分隔线，间距与组内相邻行一致。
    // Android 上「应用分流」位于订阅和网络之间。
    expect(row('应用分流').top - row('订阅').bottom, closeTo(row('节点').top - row('路由模式').bottom, 1));
    expect(row('网络').top - row('应用分流').bottom, closeTo(row('节点').top - row('路由模式').bottom, 1));
    // Android 上「应用更新」位于语言和关于之间。
    expect(row('应用更新').top - row('语言').bottom, closeTo(row('语言').top - row('主题').bottom, 1));
    expect(row('关于').top - row('应用更新').bottom, closeTo(row('语言').top - row('主题').bottom, 1));

    final chevrons = find.descendant(
      of: page,
      matching: find.byIcon(LucideIcons.chevronRight),
    );
    expect(chevrons, findsWidgets);
    final chevronRight = tester.getRect(chevrons.first).right;
    for (var i = 0; i < chevrons.evaluate().length; i++) {
      expect(tester.getRect(chevrons.at(i)).right, closeTo(chevronRight, 0.5));
    }

    await tester.tap(find.descendant(of: page, matching: find.text('网络')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));

    final network = find.byType(NetworkPage);
    final networkChevrons = find.descendant(
      of: network,
      matching: find.byIcon(LucideIcons.chevronRight),
    );
    expect(networkChevrons, findsWidgets);
    final networkRight = tester.getRect(networkChevrons.first).right;
    for (var i = 0; i < networkChevrons.evaluate().length; i++) {
      expect(tester.getRect(networkChevrons.at(i)).right, closeTo(networkRight, 0.5));
    }
    final switches = find.descendant(of: network, matching: find.byType(Switch));
    expect(switches, findsWidgets);
    for (var i = 0; i < switches.evaluate().length; i++) {
      expect(tester.getRect(switches.at(i)).right, closeTo(networkRight, 0.5));
    }
  });

  testWidgets('关于页帮助紧挨在版本上面', (tester) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(const AirportApp());
    await tester.tap(find.byTooltip('设置'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.drag(find.byType(ListView).last, const Offset(0, -900));
    await tester.pump();
    final texts = find
        .byType(Text)
        .evaluate()
        .map((e) => (e.widget as Text).data)
        .whereType<String>()
        .toList();
    expect(texts, contains('关于'));
    final about = find.text('关于').last;
    await tester.tap(about);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));

    final aboutPage = find.byType(AboutPage);
    final help = tester.getRect(
      find.descendant(of: aboutPage, matching: find.text('帮助与常见问题')),
    );
    final version = tester.getRect(
      find.descendant(of: aboutPage, matching: find.text('版本')),
    );
    expect(help.bottom, lessThan(version.top));
    expect(version.top - help.bottom, lessThan(40));
  });
}
