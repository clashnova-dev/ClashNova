import 'dart:ui' show DisplayFeatureState, DisplayFeatureType;

import 'package:flutter/material.dart';

import 'theme.dart';

/// How the window is split. Driven by the window size and, when the system
/// reports one, the fold. No device-model checks: an iPhone and the iPhone Duo
/// cover stay one column, the Duo's inner display splits on its crease, and an
/// iPad (including Split View) uses a sidebar once the window is large enough.
class PaneSplit {
  const PaneSplit({
    required this.vertical,
    required this.leading,
    required this.gap,
    required this.trailing,
    required this.fromHinge,
  });

  /// Side-by-side when true, stacked when false (tabletop / horizontal hinge).
  final bool vertical;

  /// Width of the leading pane, or height when [vertical] is false.
  final double leading;

  /// Unusable strip occupied by the hinge, or a 1px hairline on a flat screen.
  final double gap;

  final double trailing;

  /// True when [leading] and [gap] come from a fold or hinge, so content must
  /// not be drawn across that strip.
  final bool fromHinge;

  /// One column on a phone, including iPhone Duo's cover display
  /// (466×678 pt, or 678×466 pt turned sideways).
  ///
  /// The inner display is 951×669 pt landscape and 669×951 pt portrait.
  /// Its crease is the center line. iOS does not put that crease in
  /// [MediaQueryData.displayFeatures], so the center split is how the layout
  /// stays off the fold both fully open and half-open. A reported fold still
  /// wins, for a future Flutter build and for half-open posture.
  ///
  /// Anything whose shorter side is at least 600pt and is not that inner
  /// display — an iPad, including Split View — gets a sidebar.
  static PaneSplit? resolve(MediaQueryData mq) {
    final size = mq.size;
    if (size.width <= 0 || size.height <= 0) return null;

    for (final feature in mq.displayFeatures) {
      if (feature.type != DisplayFeatureType.hinge &&
          feature.type != DisplayFeatureType.fold) {
        continue;
      }
      final bounds = feature.bounds;
      // A flat crease with no thickness does not block drawing. A hinge, a
      // fold with thickness, or a half-opened posture does.
      final obstructs =
          bounds.shortestSide > 0 ||
          feature.state == DisplayFeatureState.postureHalfOpened;
      if (!obstructs) continue;
      final verticalHinge =
          bounds.height >= size.height * 0.5 &&
          bounds.width <= bounds.height &&
          bounds.left > 0 &&
          bounds.right < size.width;
      if (verticalHinge) {
        return PaneSplit(
          vertical: true,
          leading: bounds.left,
          gap: bounds.width,
          trailing: size.width - bounds.right,
          fromHinge: true,
        );
      }
      final horizontalHinge =
          bounds.width >= size.width * 0.5 &&
          bounds.height < bounds.width &&
          bounds.top > 0 &&
          bounds.bottom < size.height;
      if (horizontalHinge) {
        return PaneSplit(
          vertical: false,
          leading: bounds.top,
          gap: bounds.height,
          trailing: size.height - bounds.bottom,
          fromHinge: true,
        );
      }
    }

    final duoInner = _iphoneDuoInner(size);
    if (duoInner != null) return duoInner;

    // 600pt on the shorter side is the phone / regular break. iPhone Duo's
    // cover stays under it in both orientations (shorter side 466pt), so a
    // sideways cover screen does not pick up the iPad sidebar.
    if (size.shortestSide >= 600 && size.width >= 600) {
      final leading = (size.width * 0.40).clamp(300.0, 440.0);
      const gap = 1.0;
      final trailing = size.width - leading - gap;
      if (trailing >= 280) {
        return PaneSplit(
          vertical: true,
          leading: leading,
          gap: gap,
          trailing: trailing,
          fromHinge: false,
        );
      }
    }
    return null;
  }

  /// iPhone Duo inner display, in points, as measured on the iOS 27 simulator.
  /// The band is wide enough for a point or two of simulator drift and narrow
  /// enough to miss an iPad mini (shorter side about 744pt).
  static PaneSplit? _iphoneDuoInner(Size size) {
    final short = size.shortestSide;
    final long = size.longestSide;
    if (short < 640 || short > 720 || long < 920 || long > 1000) return null;
    final landscape = size.width >= size.height;
    final leading = (landscape ? size.width : size.height) / 2;
    final trailing = (landscape ? size.width : size.height) - leading;
    return PaneSplit(
      vertical: landscape,
      leading: leading,
      gap: 0,
      trailing: trailing,
      fromHinge: true,
    );
  }
}

/// One side of an [AdaptivePanes] split.
class PaneFrame extends StatelessWidget {
  const PaneFrame({
    super.key,
    required this.split,
    required this.leading,
    required this.child,
  });

  final PaneSplit split;
  final bool leading;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final stacked = !split.vertical;
    // Drop insets that belong to the other pane. A trailing column must not
    // inherit the screen's left notch, and the lower half of a tabletop fold
    // must not inherit the status-bar inset (the hinge is its top edge).
    final removeLeft = split.vertical && !leading;
    final removeRight = split.vertical && leading;
    final removeTop = stacked && !leading;
    final removeBottom = stacked && leading;
    var body = child;
    if (removeBottom) {
      body = MediaQuery.removeViewInsets(
        context: context,
        removeBottom: true,
        child: body,
      );
    }
    return MediaQuery.removePadding(
      context: context,
      removeLeft: removeLeft,
      removeRight: removeRight,
      removeTop: removeTop,
      removeBottom: removeBottom,
      child: SafeArea(
        left: !removeLeft,
        right: !removeRight,
        top: !removeTop,
        bottom: !removeBottom,
        child: body,
      ),
    );
  }
}

/// Two panes that stop at a hinge, or a hairline on a flat tablet / landscape
/// phone. The host fills the screen so hinge bounds (screen coordinates) line
/// up with the gap.
class AdaptivePanes extends StatelessWidget {
  const AdaptivePanes({
    super.key,
    required this.split,
    required this.leading,
    required this.trailing,
  });

  final PaneSplit split;
  final Widget leading;
  final Widget trailing;

  @override
  Widget build(BuildContext context) {
    final lead = PaneFrame(
      key: const Key('adaptive-leading'),
      split: split,
      leading: true,
      child: leading,
    );
    final trail = PaneFrame(
      key: const Key('adaptive-trailing'),
      split: split,
      leading: false,
      child: trailing,
    );
    final seam = _seam(split);
    return ColoredBox(
      color: AppColors.paper,
      child: split.vertical
          ? Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                SizedBox(width: split.leading, child: lead),
                seam,
                Expanded(child: trail),
              ],
            )
          : Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                SizedBox(height: split.leading, child: lead),
                seam,
                Expanded(child: trail),
              ],
            ),
    );
  }

  Widget _seam(PaneSplit split) {
    if (split.gap <= 0) return const SizedBox.shrink();
    final color = split.fromHinge ? AppColors.paper : AppColors.line;
    return ColoredBox(
      color: color,
      child: split.vertical
          ? SizedBox(width: split.gap)
          : SizedBox(height: split.gap),
    );
  }
}
