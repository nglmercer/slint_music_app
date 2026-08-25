import { Glob } from "bun";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "src", "ui");
const messages = new Set<string>();
const glob = new Glob("**/*.slint");

for await (const file of glob.scan({ cwd: root, onlyFiles: true })) {
  const source = await Bun.file(join(root, file)).text();
  for (const match of source.matchAll(/@tr\(("(?:\\.|[^"])*")\)/g)) {
    messages.add(JSON.parse(match[1]!));
  }
}

const output = [
  'msgid ""',
  'msgstr "Content-Type: text/plain; charset=UTF-8\\n"',
  "",
  ...[...messages].sort().flatMap((message) => [`msgid ${JSON.stringify(message)}`, 'msgstr ""', ""]),
].join("\n");

await Bun.write(join(import.meta.dir, "..", "translations", "slint_music_app.pot"), output);
console.log(`extracted ${messages.size} messages`);
