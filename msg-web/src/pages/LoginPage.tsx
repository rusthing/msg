import { useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "@/auth/AuthContext";
import { LoginShell } from "@/login/LoginShell";
import { resolveSelfLoginReturn } from "@/lib/login-return";

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const returnUrl = resolveSelfLoginReturn(params.get("returnUrl"));

  async function submit(account: string, password: string) {
    try {
      await login(account, password);
    } catch (reason) {
      throw reason instanceof Error ? reason : new Error("登录失败，请稍后重试");
    }
    navigate(returnUrl, { replace: true });
  }

  return <LoginShell brand="msg" onSubmit={submit} />;
}

export default LoginPage;
