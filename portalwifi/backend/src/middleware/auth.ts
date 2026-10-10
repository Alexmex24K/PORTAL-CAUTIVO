import { Request, Response, NextFunction } from "express";
import jwt, { SignOptions } from "jsonwebtoken";
import { env } from "../config/env";
import type { AuthenticatedUser } from "../types";

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
    const header = req.headers.authorization;

    if (!header?.startsWith("Bearer ")) {
        res.status(401).json({ error: "Falta el token de autorización" });
        return;
    }

    const token = header.slice("Bearer ".length);

    try {
        const decoded = jwt.verify(token, env.jwtSecret) as AuthenticatedUser;
        req.user = decoded;
        next();
    } catch {
        res.status(401).json({ error: "Token de autorización inválido o expirado" });
    }
}

export function signAdminToken(user: AuthenticatedUser): string {
    const options: SignOptions = { expiresIn: env.jwtExpiresIn as SignOptions["expiresIn"] };
    return jwt.sign(user, env.jwtSecret, options);
}
