import 'dart:ui' show DisplayFeature, DisplayFeatureState, DisplayFeatureType;

import 'package:airport_mobile/adaptive.dart';
import 'package:airport_mobile/app_state.dart';
import 'package:airport_mobile/pages/home_page.dart';
import 'package:airport_mobile/pages/login_page.dart';
import 'package:airport_mobile/theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('iPhone and the iPhone Duo cover stay one column', () {
    expect(PaneSplit.resolve(_mq(const Size(390, 844))), isNull);
    expect(PaneSplit.resolve(_mq(const Size(320, 568))), isNull);
    expect(PaneSplit.resolve(_mq(const Size(430, 932))), isNull);
    expect(PaneSplit.resolve(_mq(const Size(844, 390))), isNull);
    // Cover display: 466×678 pt, and the same screen turned sideways.
    expect(PaneSplit.resolve(_mq(const Size(466, 678))), isNull);
    expect(PaneSplit.resolve(_mq(const Size(678, 466))), isNull);
  });

  test('iPhone Duo inner display splits on the center crease', () {
    final landscape = PaneSplit.resolve(_mq(const Size(951, 669)));
    expect(landscape, isNotNull);
    expect(landscape!.vertical, isTrue);
    expect(landscape.fromHinge, isTrue);
    expect(landscape.leading, closeTo(475.5, 0.1));
    expect(landscape.trailing, closeTo(475.5, 0.1));

    final portrait = PaneSplit.resolve(_mq(const Size(669, 951)));
    expect(portrait!.vertical, isFalse);
    expect(portrait.leading, closeTo(475.5, 0.1));
    expect(portrait.trailing, closeTo(475.5, 0.1));
  });

  test('iPad gets a sidebar and does not use the Duo crease split', () {
    final pad = PaneSplit.resolve(_mq(const Size(1180, 820)));
    expect(pad!.fromHinge, isFalse);
    expect(pad.leading, 440);
    expect(pad.trailing, 1180 - 440 - 1);

    final portrait = PaneSplit.resolve(_mq(const Size(820, 1180)));
    expect(portrait!.vertical, isTrue);
    expect(portrait.leading, closeTo(328, 0.1));

    final mini = PaneSplit.resolve(_mq(const Size(744, 1133)));
    expect(mini!.fromHinge, isFalse);
  });

  test('a vertical hinge splits on the hinge instead of a fixed column', () {
    final split = PaneSplit.resolve(
      _mq(
        const Size(1114, 720),
        features: const [
          DisplayFeature(
            bounds: Rect.fromLTWH(540, 0, 34, 720),
            type: DisplayFeatureType.hinge,
            state: DisplayFeatureState.postureFlat,
          ),
        ],
      ),
    );
    expect(split, isNotNull);
    expect(split!.fromHinge, isTrue);
    expect(split.vertical, isTrue);
    expect(split.leading, 540);
    expect(split.gap, 34);
    expect(split.trailing, 540);
  });

  test('a horizontal hinge stacks the two halves', () {
    final split = PaneSplit.resolve(
      _mq(
        const Size(720, 1114),
        features: const [
          DisplayFeature(
            bounds: Rect.fromLTWH(0, 540, 720, 34),
            type: DisplayFeatureType.hinge,
            state: DisplayFeatureState.postureHalfOpened,
          ),
        ],
      ),
    );
    expect(split!.vertical, isFalse);
    expect(split.leading, 540);
    expect(split.gap, 34);
    expect(split.trailing, 540);
  });

  testWidgets(
    'home and login lay out on iPhone, Duo and iPad without overflow',
    (tester) async {
      final cases = <_Surface>[
        const _Surface(Size(390, 844), top: 59, bottom: 34),
        const _Surface(Size(320, 568), top: 20, bottom: 0),
        const _Surface(Size(430, 932), top: 59, bottom: 34),
        const _Surface(Size(844, 390), left: 59, right: 34),
        const _Surface(Size(466, 678), right: 84, bottom: 34),
        const _Surface(Size(678, 466), right: 84, bottom: 34),
        const _Surface(Size(951, 669), right: 84, bottom: 34),
        const _Surface(Size(669, 951), top: 82, bottom: 34),
        const _Surface(Size(820, 1180), top: 24, bottom: 20),
        const _Surface(Size(1024, 1366), top: 24, bottom: 20),
        const _Surface(Size(1180, 820), top: 24, bottom: 20),
        const _Surface(Size(1366, 1024), top: 24, bottom: 20),
        const _Surface(
          Size(1114, 720),
          top: 24,
          hinge: DisplayFeature(
            bounds: Rect.fromLTWH(540, 0, 34, 720),
            type: DisplayFeatureType.hinge,
            state: DisplayFeatureState.postureFlat,
          ),
        ),
        const _Surface(
          Size(720, 1114),
          top: 24,
          hinge: DisplayFeature(
            bounds: Rect.fromLTWH(0, 540, 720, 34),
            type: DisplayFeatureType.hinge,
            state: DisplayFeatureState.postureHalfOpened,
          ),
        ),
      ];

      for (final surface in cases) {
        await _pump(tester, surface, const HomePage());
        expect(tester.takeException(), isNull, reason: 'home ${surface.size}');
        final resolved = PaneSplit.resolve(
          _mq(
            surface.size,
            features: [if (surface.hinge != null) surface.hinge!],
          ),
        );
        expect(
          find.byKey(const Key('adaptive-leading')),
          resolved == null ? findsNothing : findsOneWidget,
          reason: 'home panes ${surface.size}',
        );
        if (surface.hinge != null &&
            surface.hinge!.bounds.width < surface.hinge!.bounds.height) {
          expect(
            tester.getSize(find.byKey(const Key('adaptive-leading'))).width,
            540,
          );
        }

        await _pump(tester, surface, const LoginPage());
        expect(tester.takeException(), isNull, reason: 'login ${surface.size}');
        expect(find.text('ClashNova'), findsWidgets);
      }
    },
  );
}

MediaQueryData _mq(Size size, {List<DisplayFeature> features = const []}) {
  return MediaQueryData(size: size, displayFeatures: features);
}

class _Surface {
  const _Surface(
    this.size, {
    this.left = 0,
    this.top = 0,
    this.right = 0,
    this.bottom = 0,
    this.hinge,
  });

  final Size size;
  final double left;
  final double top;
  final double right;
  final double bottom;
  final DisplayFeature? hinge;
}

Future<void> _pump(WidgetTester tester, _Surface surface, Widget home) async {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = surface.size;
  tester.view.padding = FakeViewPadding(
    left: surface.left,
    top: surface.top,
    right: surface.right,
    bottom: surface.bottom,
  );
  tester.view.viewPadding = tester.view.padding;
  tester.view.displayFeatures = [if (surface.hinge != null) surface.hinge!];
  addTearDown(tester.view.reset);

  final state = AppState();
  addTearDown(state.dispose);
  await tester.pumpWidget(
    AppScope(
      state: state,
      child: MaterialApp(theme: buildAppTheme(Brightness.light), home: home),
    ),
  );
  await tester.pump();
}
