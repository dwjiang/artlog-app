import process from "node:process";

/** This process's environment for a Convex CLI call, without the variables whose names match `drop`. */
export function convexCliEnv(drop: RegExp): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([name, value]) =>
        !drop.test(name)
        // A sourced .env.local exports the deploy key's tail as an empty variable the CLI rejects.
        && !(name.startsWith("ey") && value === ""),
    ),
  );
}
