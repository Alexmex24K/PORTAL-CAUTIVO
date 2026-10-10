import { Request, Response, NextFunction } from "express";
import { logger } from "../config/logger";

export function notFoundHandler(req: Request, res: Response): void {
    res.status(404).json({ error: `Ruta no encontrada: ${req.method} ${req.path}` });
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
    logger.error({ err, path: req.path, method: req.method }, "Error no controlado");

    if (res.headersSent) {
        return;
    }

    res.status(500).json({ error: "Error interno del servidor" });
}
