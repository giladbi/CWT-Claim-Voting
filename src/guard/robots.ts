import type { Request, Response, NextFunction } from "express";

/** Every page is noindex unless the row was approved for indexing. */
export function noindexMiddleware() {
  return (req: Request, res: Response, next: NextFunction): void => {
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    next();
  };
}

export function robotsTxt(_req: Request, res: Response): void {
  res.type("text/plain").send("User-agent: *\nDisallow: /\n");
}
