import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { InstanceStore } from "../production/instance-store.js";
import { openWithDirectoryClaims, type DirectoryClaims } from "./project-directory-claims.js";

export type DeploymentZone = DirectoryClaims["zone"];

export class ProductionStore extends InstanceStore {
  readonly exchange: string;
  constructor(
    readonly zone: DeploymentZone,
    root: string,
    exchange: string,
    readonly directoryClaims?: DirectoryClaims,
  ) {
    super(root);
    this.exchange = resolve(exchange);
    try {
      const previous = this.get<string>("zone");
      if (previous && previous !== zone) throw new Error("黄区和红区须使用独立的数据目录。");
      mkdirSync(this.exchange, { recursive: true });
      this.set("zone", zone);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
}

let production: ProductionStore | undefined;
const initializers = new Set<(store: ProductionStore) => void>();

export function productionStore(): ProductionStore {
  if (!production) throw new Error("服务尚未打开业务数据库。");
  return production;
}

/** 支持服务先导入或先打开数据库；每个状态所有者在服务对外提供连接前恢复一次。 */
export function onProductionOpen(initialize: (store: ProductionStore) => void): void {
  if (production) initialize(production);
  else initializers.add(initialize);
}
export function openProduction(
  zone: DeploymentZone,
  root: string,
  exchange: string,
  home?: string,
): ProductionStore {
  if (production) throw new Error("服务已启动。");
  const open = (claims?: DirectoryClaims) => new ProductionStore(zone, root, exchange, claims);
  const store = home ? openWithDirectoryClaims(home, zone, root, open) : open();
  production = store;
  try {
    for (const initialize of initializers) initialize(store);
    initializers.clear();
    return store;
  } catch (error) {
    store.db.close();
    production = undefined;
    throw error;
  }
}
