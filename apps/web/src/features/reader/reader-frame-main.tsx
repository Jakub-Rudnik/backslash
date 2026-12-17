import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ReaderFrame } from "@/features/reader/reader-frame";
import "@/features/reader/reader-frame.css";

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <ReaderFrame />
    </StrictMode>,
  );
}
