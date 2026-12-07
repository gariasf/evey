import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { type NetworkInterfaceInfo, networkInterfaces } from "node:os";

export function listenAddress(
  setting: string | undefined,
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
  routeTable = () => readFileSync("/proc/net/route", "utf8"),
): string {
  if (setting === undefined || setting === "localhost" || isIP(setting)) {
    return setting ?? "localhost";
  }
  const interfaceName = setting === "default-route" ? defaultRouteInterface(routeTable()) : setting;
  const address = interfaces[interfaceName]?.find((entry) => entry.family === "IPv4")?.address;
  if (address === undefined) throw new Error(`No IPv4 address on ${interfaceName}`);
  return address;
}

function defaultRouteInterface(routeTable: string) {
  const defaultRoute = routeTable
    .split("\n")
    .slice(1)
    .map((line) => line.split("\t"))
    .find((fields) => fields[1] === "00000000" && fields[7] === "00000000");
  if (defaultRoute === undefined) throw new Error("No default route");
  return defaultRoute[0];
}
