import { create } from "axios";

const api = create({
  baseURL: (process.env.EXPO_PUBLIC_API_URL?.trim() || "http://127.0.0.1:8000").replace(/\/+$/, ""),
  timeout: 10000,
});

export default api;