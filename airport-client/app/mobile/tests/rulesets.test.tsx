// Custom rule sets: added by address once the core accepts them, refused ones leave nothing behind,
// and they can be turned off, updated and removed.
import { expect, open, test } from "nsh/test";

const address = "https://rules.example.com/my-rules.json";
const root = "/group/sing-box/rule-sets";
const rules = JSON.stringify({ version: 1, rules: [{ domain_suffix: ["example.org"] }] });

async function launch(options: { refuse?: boolean; body?: string } = {}) {
  const files = new Set<string>();
  const checked: { config: string }[] = [];
  const app = await open("../../Mobile.tsx", {
    host: {
      handlers: {
        "app.secureRead": () => null,
        "app.secureWrite": () => null,
        "app.ruleRoot": () => root,
        "app.ruleWrite": (data: unknown) => {
          files.add((data as { name: string }).name);
        },
        "app.ruleCommit": (data: unknown) => {
          const { name } = data as { name: string };
          files.delete(name);
          files.add(name.replace(".part.", "."));
          return name.replace(".part.", ".");
        },
        "app.ruleDiscard": (data: unknown) => {
          files.delete((data as { name: string }).name);
        },
        "vpn.checkConfig": (data: unknown) => {
          checked.push(data as { config: string });
          return options.refuse ? "invalid rule set" : null;
        },
      },
    },
    network: { [`GET ${address}`]: { body: options.body ?? rules } } as never,
    locale: "zh-CN",
  });
  await app.press("role:button[设置]");
  await app.press("role:button[/^网络/]");
  await app.press("role:button[/^自定义规则集/]");
  await app.waitFor("还没有自定义规则集");
  const add = async (link: string) => {
    await app.press("role:button[从链接添加]");
    await app.type("label:链接", link);
    await app.press("role:button[保存]");
  };
  return { app, files, checked, add };
}

test("a rule set is added by its address, checked by the core, turned off and removed", async () => {
  const { app, files, checked, add } = await launch();
  await add(address);
  // The name and tag come from the file's name.
  await app.waitFor("my-rules · 57 B");
  expect(files.size).toBe(1);
  const [name] = [...files];
  expect(/^[a-f0-9]{16}\.json$/.test(name)).toBe(true);
  // The core saw the staged file, before it took its own name.
  expect(checked[0].config.includes(`${root}/${name.replace(".json", ".part.json")}`)).toBe(true);

  const checkedState = () => app.accessibility("role:switch[my-rules]")?.checked;
  await app.waitUntil(() => checkedState() === "true");
  await app.press("role:switch[my-rules]");
  await app.waitUntil(() => checkedState() === "false");
  // Updating downloads it again and replaces the file under the same name.
  await app.press("role:button[立即更新]");
  await app.waitUntil(() => checked.length === 2);
  await app.waitFor("my-rules · 57 B");
  expect([...files]).toEqual([name]);

  await app.press("role:button[恢复默认]");
  await app.waitFor("还没有自定义规则集");
  expect(files.size).toBe(0);
});

test("a rule set the core refuses is not kept, and a bad address or file says why", async () => {
  const { app, files, add } = await launch({ refuse: true });
  await add("http://rules.example.com/my-rules.json");
  await app.waitFor("请填写 https 链接。");
  await app.clear("label:链接");
  await app.type("label:链接", address);
  await app.press("role:button[保存]");
  await app.waitFor("规则集无法使用，已保留原来的文件。");
  expect(files.size).toBe(0);
  await app.back();
  await app.waitFor("还没有自定义规则集");
});

test("a file that is not a rule set is refused before the core sees it", async () => {
  const { app, files, checked, add } = await launch({ body: "not a rule set" });
  await add(address);
  await app.waitFor("不支持这个格式。请使用 sing-box 规则集（.srs 或 .json）。");
  expect(files.size).toBe(0);
  expect(checked.length).toBe(0);
});
