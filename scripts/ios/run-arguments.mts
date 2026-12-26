/** Whether `expo run:ios` arguments ask for nothing but the default Debug app on a simulator. */
export function wantsSimulatorApp(args: string[], simulators: ReadonlySet<string>): boolean {
  for (let index = 0; index < args.length; index++) {
    switch (args[index]) {
      case "--no-bundler":
        break;
      case "--port":
      case "-p":
        index++;
        break;
      case "--device":
      case "-d":
        index++;
        if (!simulators.has(args[index])) return false;
        break;
      default:
        return false;
    }
  }
  return true;
}
