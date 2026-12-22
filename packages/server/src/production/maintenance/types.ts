export type MaintenanceTarget = {
  product: "aireq";
  productRoot: string;
  zone: "yellow" | "red";
};

export class MaintenanceError extends Error {
  constructor(
    message: string,
    readonly commandExit: 2 | 3,
  ) {
    super(message);
  }
}
