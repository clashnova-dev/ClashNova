// components/FileTypeIcon.vue: the vscode-icons glyph of a file's extension, in its own colours.
import { Image, type ImageAsset } from "nsh";
import audio from "../icons/file-types/file-type-audio.svg";
import css from "../icons/file-types/file-type-css.svg";
import csv from "../icons/file-types/file-type-csv.svg";
import defaultFile from "../icons/file-types/default-file.svg";
import excel from "../icons/file-types/file-type-excel.svg";
import go from "../icons/file-types/file-type-go.svg";
import html from "../icons/file-types/file-type-html.svg";
import image from "../icons/file-types/file-type-image.svg";
import java from "../icons/file-types/file-type-java.svg";
import js from "../icons/file-types/file-type-js.svg";
import json from "../icons/file-types/file-type-json.svg";
import markdown from "../icons/file-types/file-type-markdown.svg";
import pdf from "../icons/file-types/file-type-pdf2.svg";
import powerpoint from "../icons/file-types/file-type-powerpoint.svg";
import python from "../icons/file-types/file-type-python.svg";
import rust from "../icons/file-types/file-type-rust.svg";
import shell from "../icons/file-types/file-type-shell.svg";
import sql from "../icons/file-types/file-type-sql.svg";
import svg from "../icons/file-types/file-type-svg.svg";
import text from "../icons/file-types/file-type-text.svg";
import ts from "../icons/file-types/file-type-typescript.svg";
import video from "../icons/file-types/file-type-video.svg";
import word from "../icons/file-types/file-type-word.svg";
import yaml from "../icons/file-types/file-type-yaml.svg";
import zip from "../icons/file-types/file-type-zip.svg";

const byExtension: Record<string, ImageAsset> = {
  md: markdown,
  pdf,
  doc: word,
  docx: word,
  odt: word,
  rtf: word,
  pages: word,
  xls: excel,
  xlsx: excel,
  ods: excel,
  numbers: excel,
  csv,
  ppt: powerpoint,
  pptx: powerpoint,
  odp: powerpoint,
  key: powerpoint,
  zip,
  rar: zip,
  "7z": zip,
  gz: zip,
  tar: zip,
  bz2: zip,
  xz: zip,
  png: image,
  jpg: image,
  jpeg: image,
  gif: image,
  webp: image,
  heic: image,
  avif: image,
  bmp: image,
  tiff: image,
  svg,
  mp3: audio,
  wav: audio,
  flac: audio,
  aac: audio,
  m4a: audio,
  ogg: audio,
  mp4: video,
  mov: video,
  mkv: video,
  webm: video,
  avi: video,
  m4v: video,
  js,
  jsx: js,
  mjs: js,
  cjs: js,
  ts,
  tsx: ts,
  py: python,
  go,
  rs: rust,
  java,
  html,
  htm: html,
  css,
  json,
  yaml,
  yml: yaml,
  sh: shell,
  bash: shell,
  zsh: shell,
  sql,
  txt: text,
  log: text,
  ini: text,
  conf: text,
};

export function FileTypeIcon(props: { name: string; size?: number }) {
  const source = () => {
    const base = props.name.split(/[\\/]/).pop() || "";
    const dot = base.lastIndexOf(".");
    const extension = dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
    return byExtension[extension] || defaultFile;
  };
  return <Image src={source()} class="shrink-0" style={{ width: props.size ?? 28, height: props.size ?? 28 }} />;
}
