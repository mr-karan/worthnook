const VALUE_FLAGS = new Set(["--server", "--api-key", "--api-key-file"]);

/** Moves global flags, including `--flag=value` forms, into `global`. Everything else stays in `rest`. */
export function splitGlobalArgs(argv: string[]): {
  global: string[];
  rest: string[];
} {
  const global: string[] = [];
  const rest: string[] = [];
  // After the command word, --help belongs to that command. --json is global on either side.
  let sawCommand = false;
  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg === undefined) break;
    if (arg === "--") {
      rest.push(...argv.slice(i));
      break;
    }
    if (arg === "--json") {
      global.push(arg);
      i++;
      continue;
    }
    if (arg === "-h" || arg === "--help") {
      if (sawCommand) rest.push(arg);
      else global.push(arg);
      i++;
      continue;
    }
    const eq = arg.indexOf("=");
    if (eq > 0) {
      const name = arg.slice(0, eq);
      if (VALUE_FLAGS.has(name)) {
        global.push(arg);
        i++;
        continue;
      }
    } else if (VALUE_FLAGS.has(arg)) {
      global.push(arg);
      i++;
      const value = argv[i];
      if (value !== undefined) {
        global.push(value);
        i++;
      }
      continue;
    }
    rest.push(arg);
    if (!arg.startsWith("-")) sawCommand = true;
    i++;
  }
  return { global, rest };
}
