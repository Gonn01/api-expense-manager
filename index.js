import express from "express";
import cors from "cors";
import routesIndex from "./routes/index.js";
import { logBlue, logGray } from "./utils/logs-custom.js";
import { errorMiddleware } from "./utils/errors.js";
import { PORT } from "./config/env.js";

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


app.use((req, res, next) => {
    logGray(`${req.method} ${req.originalUrl}`);
    next();
});

app.use("/api", routesIndex);

app.use(errorMiddleware);

app.listen(PORT, () => {
    logBlue(`Servidor corriendo en http://localhost:${PORT}`);
});