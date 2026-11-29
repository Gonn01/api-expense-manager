import express from "express";
import cors from "cors";
import routesIndex from "./routes/index.js";
import { logBlue, logGray } from "./utils/logs_custom.js";
import { errorMiddleware } from "./utils/errors.js";

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(cors({
    origin: [
        'https://web-plataformas-de-desarrollo.vercel.app',
        'https://web-plataformas-de-desarrollo-dev.vercel.app',
        'http://localhost:5173',
        'https://www.expense-manager.app',
    ],
}));
app.use(express.json());

const port = process.env.PORT || 3000;

app.use((req, res, next) => {
    logGray(`${req.method} ${req.originalUrl}`);
    next();
});

app.use("/api", routesIndex);

app.use(errorMiddleware);

app.listen(port, () => {
    logBlue(`Servidor corriendo en http://localhost:${port}`);
});