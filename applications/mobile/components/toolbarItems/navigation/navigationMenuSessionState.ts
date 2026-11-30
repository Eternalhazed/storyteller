import { type XrayScope } from "@/store/xrayNavigation"

let lastXrayScope: XrayScope = "now"

export function getLastXrayScope() {
  return lastXrayScope
}

export function setLastXrayScope(scope: XrayScope) {
  lastXrayScope = scope
}
