import "express-serve-static-core";

declare module "express-serve-static-core" {
  interface Request {
    auth?: {
      userId: number;
      username: string;
      roleCode: string;
      deptId: number | null;
    };
  }
}
