// The Lucide glyphs the Vue shell draws with @lucide/vue, as SVG assets. Size and color come from
// classes (`size-*`, `tint-*`), since an image does not inherit the text color.
import { Image } from "nsh";
import check from "../icons/check.svg";
import alert from "../icons/circle-exclamation-point.svg";
import chevronDown from "../icons/chevron-down.svg";
import help from "../icons/circle-question-mark.svg";
import info from "../icons/info.svg";
import link from "../icons/link.svg";
import minus from "../icons/minus.svg";
import house from "../icons/nav-house.svg";
import layers from "../icons/nav-layers.svg";
import network from "../icons/nav-network.svg";
import radar from "../icons/nav-radar.svg";
import rss from "../icons/nav-rss.svg";
import scrollText from "../icons/nav-scroll-text.svg";
import settings from "../icons/nav-settings.svg";
import navShare from "../icons/nav-share-2.svg";
import plus from "../icons/plus.svg";
import qrCode from "../icons/qr-code.svg";
import refresh from "../icons/refresh-cw.svg";
import shieldAlert from "../icons/shield-exclamation-point.svg";
import square from "../icons/square.svg";
import trash from "../icons/trash.svg";
import close from "../icons/x.svg";
import arrowDown from "../icons/arrow-down.svg";
import arrowRight from "../icons/arrow-right.svg";
import arrowUp from "../icons/arrow-up.svg";
import chevronRight from "../icons/chevron-right.svg";
import eye from "../icons/eye.svg";
import eyeOff from "../icons/eye-off.svg";
import loader from "../icons/loader-circle.svg";
import power from "../icons/power.svg";
import grip from "../icons/grip-vertical.svg";
import search from "../icons/search.svg";
import sliders from "../icons/sliders-horizontal.svg";
import sortDown from "../icons/arrow-down-wide-narrow.svg";
import wifi from "../icons/wifi.svg";
import zap from "../icons/zap.svg";
import caseSensitive from "../icons/case-sensitive.svg";
import wholeWord from "../icons/whole-word.svg";
import regex from "../icons/regex.svg";
import chevronsDown from "../icons/chevrons-down.svg";
import copy from "../icons/copy.svg";
import download from "../icons/download.svg";
import pause from "../icons/pause.svg";
import play from "../icons/play.svg";
import appWindow from "../icons/app-window.svg";
import arrowUpRight from "../icons/arrow-up-right.svg";
import ban from "../icons/ban.svg";
import route from "../icons/route.svg";
import shieldCheck from "../icons/shield-check.svg";
import chevronLeft from "../icons/chevron-left.svg";
import chevronsLeft from "../icons/chevrons-left.svg";
import chevronsRight from "../icons/chevrons-right.svg";
import pencil from "../icons/pencil.svg";
import files from "../icons/files.svg";
import monitor from "../icons/monitor.svg";
import sun from "../icons/sun.svg";
import moon from "../icons/moon.svg";
import externalLink from "../icons/external-link.svg";
import arrowLeft from "../icons/arrow-left.svg";
import disclosure from "../icons/disclosure.svg";
import folderOpen from "../icons/folder-open.svg";
import github from "../icons/brand-github.svg";
import xBrand from "../icons/brand-x.svg";
import telegram from "../icons/brand-telegram.svg";
import activity from "../icons/activity.svg";
import circleCheck from "../icons/circle-check.svg";
import crosshair from "../icons/crosshair.svg";
import gauge from "../icons/gauge.svg";
import globe from "../icons/globe.svg";
import networkNodes from "../icons/network.svg";
import shield from "../icons/shield.svg";
import wrench from "../icons/wrench.svg";
import clipboardPaste from "../icons/clipboard-paste.svg";
import braces from "../icons/braces.svg";
import maximize from "../icons/maximize-2.svg";
import minimize from "../icons/minimize-2.svg";
import file from "../icons/file.svg";
import inbox from "../icons/inbox.svg";
import laptop from "../icons/laptop.svg";
import link2 from "../icons/link-2.svg";
import messageSquare from "../icons/message-square.svg";
import paperclip from "../icons/paperclip.svg";
import radio from "../icons/radio.svg";
import server from "../icons/server.svg";
import cog from "../icons/settings.svg";
import smartphone from "../icons/smartphone.svg";
import tablet from "../icons/tablet.svg";
import tv from "../icons/tv.svg";
import unlink from "../icons/unlink.svg";

const icons = {
  alert,
  check,
  chevronDown,
  help,
  info,
  link,
  minus,
  house,
  layers,
  network,
  radar,
  rss,
  scrollText,
  settings,
  navShare,
  plus,
  qrCode,
  refresh,
  shieldAlert,
  square,
  trash,
  close,
  arrowDown,
  arrowRight,
  arrowUp,
  chevronRight,
  eye,
  eyeOff,
  loader,
  power,
  grip,
  search,
  sliders,
  sortDown,
  wifi,
  zap,
  caseSensitive,
  wholeWord,
  regex,
  chevronsDown,
  copy,
  download,
  pause,
  play,
  appWindow,
  arrowUpRight,
  ban,
  route,
  shieldCheck,
  chevronLeft,
  chevronsLeft,
  chevronsRight,
  pencil,
  files,
  monitor,
  sun,
  moon,
  externalLink,
  arrowLeft,
  disclosure,
  folderOpen,
  github,
  xBrand,
  telegram,
  activity,
  circleCheck,
  crosshair,
  gauge,
  globe,
  networkNodes,
  shield,
  wrench,
  clipboardPaste,
  braces,
  maximize,
  minimize,
  file,
  inbox,
  laptop,
  link2,
  messageSquare,
  paperclip,
  radio,
  server,
  cog,
  smartphone,
  tablet,
  tv,
  unlink,
};

export type IconName = keyof typeof icons;

export function Icon(props: { name: IconName; class: string }) {
  return <Image src={icons[props.name]} class={props.class} />;
}
