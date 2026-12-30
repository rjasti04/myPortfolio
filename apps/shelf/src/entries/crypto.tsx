import "@/shell/base.css";
import "@/apps/crypto/theme.css";
import { CryptoPage } from "@/apps/crypto/CryptoPage.tsx";
import { mount } from "@/shell/mount.tsx";

mount("crypto", <CryptoPage />);
