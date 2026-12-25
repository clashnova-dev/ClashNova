// The icons the Flutter app draws: the Lucide set, Material's back arrows and the brand marks. An
// image does not take the text color, so a `tint-*` class gives each its color.
import { Image, platform } from "nsh";
import brandGithub from "../assets/brand-github.svg";
import brandTelegram from "../assets/brand-telegram.svg";
import brandX from "../assets/brand-x.svg";
import backAndroid from "../icons/back-android.svg";
import backIos from "../icons/back-ios.svg";
import appWindow from "../icons/app-window.svg";
import arrowDown from "../icons/arrow-down.svg";
import arrowDownWideNarrow from "../icons/arrow-down-wide-narrow.svg";
import arrowUp from "../icons/arrow-up.svg";
import check from "../icons/check.svg";
import chevronDown from "../icons/chevron-down.svg";
import chevronRight from "../icons/chevron-right.svg";
import circle from "../icons/circle.svg";
import circleAlert from "../icons/circle-alert.svg";
import circleCheck from "../icons/circle-check.svg";
import circleHelp from "../icons/circle-help.svg";
import circleMinus from "../icons/circle-minus.svg";
import circleUserRound from "../icons/circle-user-round.svg";
import clipboard from "../icons/clipboard.svg";
import copy from "../icons/copy.svg";
import cpu from "../icons/cpu.svg";
import download from "../icons/download.svg";
import file from "../icons/file.svg";
import fileText from "../icons/file-text.svg";
import fileUp from "../icons/file-up.svg";
import gauge from "../icons/gauge.svg";
import globe from "../icons/globe.svg";
import gripVertical from "../icons/grip-vertical.svg";
import info from "../icons/info.svg";
import languages from "../icons/languages.svg";
import laptop from "../icons/laptop.svg";
import layers from "../icons/layers.svg";
import link from "../icons/link.svg";
import link2 from "../icons/link-2.svg";
import listFilter from "../icons/list-filter.svg";
import logOut from "../icons/log-out.svg";
import monitor from "../icons/monitor.svg";
import monitorSmartphone from "../icons/monitor-smartphone.svg";
import network from "../icons/network.svg";
import paperclip from "../icons/paperclip.svg";
import plane from "../icons/plane.svg";
import plus from "../icons/plus.svg";
import power from "../icons/power.svg";
import qrCode from "../icons/qr-code.svg";
import radio from "../icons/radio.svg";
import refreshCw from "../icons/refresh-cw.svg";
import rotateCcw from "../icons/rotate-ccw.svg";
import route from "../icons/route.svg";
import rss from "../icons/rss.svg";
import scanLine from "../icons/scan-line.svg";
import scanQrCode from "../icons/scan-qr-code.svg";
import scrollText from "../icons/scroll-text.svg";
import search from "../icons/search.svg";
import server from "../icons/server.svg";
import settings from "../icons/settings.svg";
import share2 from "../icons/share-2.svg";
import shield from "../icons/shield.svg";
import slidersHorizontal from "../icons/sliders-horizontal.svg";
import smartphone from "../icons/smartphone.svg";
import square from "../icons/square.svg";
import squareCheck from "../icons/square-check.svg";
import sunMoon from "../icons/sun-moon.svg";
import tablet from "../icons/tablet.svg";
import tag from "../icons/tag.svg";
import trash2 from "../icons/trash-2.svg";
import triangleAlert from "../icons/triangle-alert.svg";
import tv from "../icons/tv.svg";
import unlink from "../icons/unlink.svg";
import waypoints from "../icons/waypoints.svg";
import wifi from "../icons/wifi.svg";
import x from "../icons/x.svg";
import zap from "../icons/zap.svg";

const icons = {
  back: platform.os === "android" ? backAndroid : backIos,
  brandGithub,
  brandTelegram,
  brandX,
  appWindow,
  arrowDown,
  arrowDownWideNarrow,
  arrowUp,
  check,
  chevronDown,
  chevronRight,
  circle,
  circleAlert,
  circleCheck,
  circleHelp,
  circleMinus,
  circleUserRound,
  clipboard,
  copy,
  cpu,
  download,
  file,
  fileText,
  fileUp,
  gauge,
  globe,
  gripVertical,
  info,
  languages,
  laptop,
  layers,
  link,
  link2,
  listFilter,
  logOut,
  monitor,
  monitorSmartphone,
  network,
  paperclip,
  plane,
  plus,
  power,
  qrCode,
  radio,
  refreshCw,
  rotateCcw,
  route,
  rss,
  scanLine,
  scanQrCode,
  scrollText,
  search,
  server,
  settings,
  share2,
  shield,
  slidersHorizontal,
  smartphone,
  square,
  squareCheck,
  sunMoon,
  tablet,
  tag,
  trash2,
  triangleAlert,
  tv,
  unlink,
  waypoints,
  wifi,
  x,
  zap,
};

export type IconName = keyof typeof icons;

export function Icon(props: { name: IconName; size?: number; class?: string }) {
  const size = () => props.size ?? 24;
  return <Image src={icons[props.name]} class={props.class} style={{ width: size(), height: size() }} />;
}
