"use client";

import { BrandMark } from "@/components/brand-mark";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { getSignupError, getSignupPasswordRules } from "@/lib/signup-password";
import { setRememberLogin } from "@/lib/supabase/client";
import { getLoginErrorMessage } from "@/lib/login-error";
import { getSafeReturnUrl } from "@/lib/utils";
import { CheckCircle2, Circle } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { SocialLoginButtons } from "./social-login-buttons";

function AuthPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { signIn, signUp, signInWithGoogle, signInWithKakao, loading } =
    useAuth();
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState("login");

  // URL 파라미터에서 오류 확인
  useEffect(() => {
    const errorParam = searchParams.get("error");
    if (errorParam === "oauth_error") {
      setError("소셜 로그인 중 오류가 발생했습니다. 다시 시도해주세요.");
    } else if (errorParam === "callback_error") {
      setError("로그인 처리 중 오류가 발생했습니다. 다시 시도해주세요.");
    }
  }, [searchParams]);

  // 로그인 폼 상태
  const [loginForm, setLoginForm] = useState({
    email: "",
    password: "",
    remember: true,
  });

  // 회원가입 폼 상태
  const [registerForm, setRegisterForm] = useState({
    username: "",
    email: "",
    password: "",
    confirmPassword: "",
    agreeAll: false,
    agreeTerms: false,
    agreePrivacy: false,
    agreeLocation: false,
  });

  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [mismatch, setMismatch] = useState(false);
  const passwordRules = getSignupPasswordRules(registerForm.password);

  const showPasswordError = (message: string) => {
    setPasswordError(message);
    passwordRef.current?.focus();
  };

  // 로그인 폼 핸들러
  const handleLoginChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value, type, checked } = e.target;
    setLoginForm((prev) => ({
      ...prev,
      [name]: type === "checkbox" ? checked : value,
    }));
  };

  // 회원가입 폼 핸들러
  const handleRegisterChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value, type, checked } = e.target;
    if (name === "password") {
      setPasswordError(null);
    }
    if (name === "password" || name === "confirmPassword") {
      setMismatch(false);
    }
    setRegisterForm((prev) => ({
      ...prev,
      [name]: type === "checkbox" ? checked : value,
    }));
  };

  const handleAgreeAllChange = (checked: boolean) => {
    setRegisterForm((prev) => ({
      ...prev,
      agreeAll: checked,
      agreeTerms: checked,
      agreePrivacy: checked,
      agreeLocation: checked,
    }));
  };

  useEffect(() => {
    setRegisterForm((prev) => {
      const agreeAll =
        prev.agreeTerms && prev.agreePrivacy && prev.agreeLocation;
      return prev.agreeAll === agreeAll ? prev : { ...prev, agreeAll };
    });
  }, [
    registerForm.agreeTerms,
    registerForm.agreePrivacy,
    registerForm.agreeLocation,
  ]);

  // 로그인 제출
  const handleLoginSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);

    setRememberLogin(loginForm.remember);
    const { error } = await signIn(loginForm.email, loginForm.password);

    if (error) {
      setError(getLoginErrorMessage(error));
    } else {
      // returnUrl 파라미터 확인하여 안전한 URL로 리다이렉트
      const returnUrl = searchParams.get("returnUrl");

      const safeReturnUrl = getSafeReturnUrl(returnUrl, "/");

      toast({
        title: "로그인 성공",
        description: `${safeReturnUrl}로 이동합니다.`,
      });

      router.push(safeReturnUrl);
    }
  };

  // 회원가입 제출
  const handleRegisterSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    setPasswordError(null);

    const missing = passwordRules.filter((rule) => !rule.met);
    if (missing.length) {
      const labels = missing.map((rule) => rule.label).join(", ");
      showPasswordError(`${labels} 조건을 확인해 주세요.`);
      return;
    }

    if (registerForm.password !== registerForm.confirmPassword) {
      setMismatch(true);
      confirmRef.current?.focus();
      return;
    }

    // 약관 동의 확인
    if (
      !registerForm.agreeTerms ||
      !registerForm.agreePrivacy ||
      !registerForm.agreeLocation
    ) {
      setError("모든 필수 약관에 동의해주세요.");
      return;
    }

    const { error } = await signUp(registerForm.email, registerForm.password, {
      username: registerForm.username,
    });

    if (error) {
      const problem = getSignupError(error);
      if (problem.field === "password") {
        showPasswordError(problem.message);
      } else {
        setError(problem.message);
      }
    } else {
      toast({
        title: "회원가입 성공",
        description: "이메일을 확인하여 계정을 인증해주세요.",
      });
      router.push("/login");
    }
  };

  // 소셜 로그인 핸들러
  const handleGoogleSignIn = async () => {
    try {
      setRememberLogin(loginForm.remember);
      await signInWithGoogle();
    } catch (error) {
      setError("구글 로그인 중 오류가 발생했습니다.");
    }
  };

  const handleKakaoSignIn = async () => {
    try {
      setRememberLogin(loginForm.remember);
      await signInWithKakao();
    } catch (error) {
      setError("카카오 로그인 중 오류가 발생했습니다.");
    }
  };

  const errorBox = error && (
    <div
      role="alert"
      className="w-full p-3 bg-red-100 text-red-800 rounded-md text-sm"
    >
      {error}
    </div>
  );

  return (
    <div className="min-h-screen flex items-center justify-center bg-muted/60 px-4 py-6">
      <div className="w-full max-w-md">
        <div className="text-center mb-6">
          <div className="flex justify-center mb-2">
            <BrandMark size={56} />
          </div>
          <h1 className="text-2xl font-bold text-foreground">Refill Spot</h1>
          <p className="text-muted-foreground mt-1">무한리필 가게 찾기</p>
        </div>

        {activeTab === "login" && errorBox && (
          <div className="mb-4">{errorBox}</div>
        )}

        <Tabs
          value={activeTab}
          className="w-full rounded-xl border bg-card"
          onValueChange={(tab) => {
            setActiveTab(tab);
            setError(null);
            setPasswordError(null);
            setMismatch(false);
          }}
        >
          <TabsList className="grid w-full grid-cols-2 rounded-none border-b bg-transparent p-0">
            <TabsTrigger className={authTabClass} value="login">
              로그인
            </TabsTrigger>
            <TabsTrigger className={authTabClass} value="register">
              회원가입
            </TabsTrigger>
          </TabsList>

          <TabsContent className="mt-0" value="login">
            <Card className="border-0">
              <form onSubmit={handleLoginSubmit}>
                <CardHeader>
                  <CardTitle>로그인</CardTitle>
                  <CardDescription>
                    계정 정보를 입력하여 로그인하세요
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="email">이메일</Label>
                    <Input
                      className="h-11 rounded-lg"
                      id="email"
                      name="email"
                      type="email"
                      placeholder="name@example.com"
                      value={loginForm.email}
                      onChange={handleLoginChange}
                      required
                    />
                  </div>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label htmlFor="password">비밀번호</Label>
                      <Link
                        href="/forgot-password"
                        className="text-sm text-primary hover:underline"
                      >
                        비밀번호 찾기
                      </Link>
                    </div>
                    <Input
                      className="h-11 rounded-lg"
                      id="password"
                      name="password"
                      type="password"
                      placeholder="비밀번호를 입력하세요"
                      value={loginForm.password}
                      onChange={handleLoginChange}
                      required
                    />
                  </div>
                  <div className="flex items-center space-x-2">
                    <Checkbox
                      className="h-6 w-6"
                      id="remember"
                      name="remember"
                      checked={loginForm.remember}
                      onCheckedChange={(checked) =>
                        setLoginForm((prev) => ({
                          ...prev,
                          remember: !!checked,
                        }))
                      }
                    />
                    <Label htmlFor="remember" className="text-sm">
                      로그인 상태 유지
                    </Label>
                  </div>
                </CardContent>
                <CardFooter className="flex flex-col space-y-4">
                  <Button
                    type="submit"
                    className="h-11 w-full rounded-lg bg-primary hover:bg-primary/90"
                    disabled={loading}
                  >
                    {loading ? "로그인 중..." : "로그인"}
                  </Button>

                  <div className="relative w-full">
                    <div className="absolute inset-0 flex items-center">
                      <span className="w-full border-t" />
                    </div>
                    <div className="relative flex justify-center text-xs uppercase">
                      <span className="bg-card px-2 text-muted-foreground">
                        또는 소셜 로그인
                      </span>
                    </div>
                  </div>

                  <SocialLoginButtons
                    loading={loading}
                    onGoogleSignIn={handleGoogleSignIn}
                    onKakaoSignIn={handleKakaoSignIn}
                  />
                </CardFooter>
              </form>
            </Card>
          </TabsContent>

          <TabsContent className="mt-0" value="register">
            <Card className="border-0">
              <form onSubmit={handleRegisterSubmit}>
                <CardHeader>
                  <CardTitle>회원가입</CardTitle>
                  <CardDescription>
                    새 계정을 만들어 Refill Spot을 이용하세요
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="username">사용자명</Label>
                    <Input
                      className="h-11 rounded-lg"
                      id="username"
                      name="username"
                      type="text"
                      placeholder="사용자명을 입력하세요"
                      value={registerForm.username}
                      onChange={handleRegisterChange}
                      required
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="register-email">이메일</Label>
                    <Input
                      className="h-11 rounded-lg"
                      id="register-email"
                      name="email"
                      type="email"
                      placeholder="name@example.com"
                      value={registerForm.email}
                      onChange={handleRegisterChange}
                      required
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="register-password">비밀번호</Label>
                    <Input
                      className="h-11 rounded-lg"
                      ref={passwordRef}
                      id="register-password"
                      autoComplete="new-password"
                      aria-invalid={!!passwordError}
                      aria-describedby={
                        passwordError
                          ? "signup-password-rules signup-password-error"
                          : "signup-password-rules"
                      }
                      name="password"
                      type="password"
                      placeholder="비밀번호를 입력하세요"
                      value={registerForm.password}
                      onChange={handleRegisterChange}
                      required
                    />
                    <ul
                      id="signup-password-rules"
                      aria-label="비밀번호 조건"
                      aria-live="polite"
                      className="flex max-w-xs flex-wrap gap-x-3 gap-y-1 text-sm"
                    >
                      {passwordRules.map(({ label, met }) => {
                        const Icon = met ? CheckCircle2 : Circle;
                        return (
                          <li
                            key={label}
                            className={`flex items-center gap-1 ${
                              met
                                ? "text-green-700 dark:text-green-400"
                                : passwordError
                                  ? "text-red-700 dark:text-red-400"
                                  : "text-muted-foreground"
                            }`}
                          >
                            <Icon aria-hidden="true" size={16} />
                            {label}
                            <span className="sr-only">
                              {met ? " 충족됨" : " 필요"}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                    {passwordError && (
                      <p
                        role="alert"
                        id="signup-password-error"
                        className="text-sm text-red-700 dark:text-red-400"
                      >
                        {passwordError}
                      </p>
                    )}
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="confirm-password">비밀번호 확인</Label>
                    <Input
                      className="h-11 rounded-lg"
                      ref={confirmRef}
                      id="confirm-password"
                      autoComplete="new-password"
                      aria-invalid={mismatch}
                      aria-describedby={
                        mismatch ? "confirm-password-error" : undefined
                      }
                      name="confirmPassword"
                      type="password"
                      placeholder="비밀번호를 다시 입력하세요"
                      value={registerForm.confirmPassword}
                      onChange={handleRegisterChange}
                      required
                    />
                    {mismatch && (
                      <p
                        role="alert"
                        id="confirm-password-error"
                        className="text-sm text-red-700 dark:text-red-400"
                      >
                        비밀번호가 일치하지 않습니다.
                      </p>
                    )}
                  </div>
                  <div className="space-y-3 rounded-lg border border-border p-4">
                    <div className="flex items-center space-x-2">
                      <Checkbox
                        className="h-6 w-6"
                        id="agree-all"
                        name="agreeAll"
                        checked={registerForm.agreeAll}
                        onCheckedChange={handleAgreeAllChange}
                      />
                      <Label htmlFor="agree-all" className="text-sm font-bold">
                        전체 동의
                      </Label>
                    </div>
                    <div className="border-t border-border pt-3 space-y-2">
                      <div className="flex items-center space-x-2">
                        <Checkbox
                          className="h-6 w-6"
                          id="agree-terms"
                          name="agreeTerms"
                          checked={registerForm.agreeTerms}
                          onCheckedChange={(checked) =>
                            setRegisterForm((prev) => ({
                              ...prev,
                              agreeTerms: !!checked,
                            }))
                          }
                        />
                        <Label htmlFor="agree-terms" className="text-sm">
                          <Link
                            href="/terms"
                            className="text-primary hover:underline"
                            target="_blank"
                          >
                            이용약관
                          </Link>
                          에 동의합니다 (필수)
                        </Label>
                      </div>
                      <div className="flex items-center space-x-2">
                        <Checkbox
                          className="h-6 w-6"
                          id="agree-privacy"
                          name="agreePrivacy"
                          checked={registerForm.agreePrivacy}
                          onCheckedChange={(checked) =>
                            setRegisterForm((prev) => ({
                              ...prev,
                              agreePrivacy: !!checked,
                            }))
                          }
                        />
                        <Label htmlFor="agree-privacy" className="text-sm">
                          <Link
                            href="/privacy"
                            className="text-primary hover:underline"
                            target="_blank"
                          >
                            개인정보처리방침
                          </Link>
                          에 동의합니다 (필수)
                        </Label>
                      </div>
                      <div className="flex items-center space-x-2">
                        <Checkbox
                          className="h-6 w-6"
                          id="agree-location"
                          name="agreeLocation"
                          checked={registerForm.agreeLocation}
                          onCheckedChange={(checked) =>
                            setRegisterForm((prev) => ({
                              ...prev,
                              agreeLocation: !!checked,
                            }))
                          }
                        />
                        <Label htmlFor="agree-location" className="text-sm">
                          <Link
                            href="/location-terms"
                            className="text-primary hover:underline"
                            target="_blank"
                          >
                            위치기반서비스 이용약관
                          </Link>
                          에 동의합니다 (필수)
                        </Label>
                      </div>
                    </div>
                  </div>
                </CardContent>
                <CardFooter className="flex flex-col space-y-4">
                  {/* 가입 양식은 길어 위쪽 안내가 화면 밖으로 밀리므로 버튼 옆에 표시한다. */}
                  {errorBox}
                  <Button
                    type="submit"
                    className="h-11 w-full rounded-lg bg-primary hover:bg-primary/90"
                    disabled={loading}
                  >
                    {loading ? "가입 중..." : "회원가입"}
                  </Button>

                  <div className="relative w-full">
                    <div className="absolute inset-0 flex items-center">
                      <span className="w-full border-t" />
                    </div>
                    <div className="relative flex justify-center text-xs uppercase">
                      <span className="bg-card px-2 text-muted-foreground">
                        또는 소셜 로그인
                      </span>
                    </div>
                  </div>

                  <SocialLoginButtons
                    loading={loading}
                    onGoogleSignIn={handleGoogleSignIn}
                    onKakaoSignIn={handleKakaoSignIn}
                  />
                </CardFooter>
              </form>
            </Card>
          </TabsContent>
        </Tabs>

        <div className="text-center mt-6">
          <Link
            href="/"
            className="text-sm text-muted-foreground hover:text-primary transition-colors"
          >
            ← 홈으로 돌아가기
          </Link>
        </div>
      </div>
    </div>
  );
}

const authTabClass =
  "h-12 rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:font-bold data-[state=active]:text-primary data-[state=active]:shadow-none";

export default function AuthPage() {
  return (
    <Suspense fallback={<div>Loading...</div>}>
      <AuthPageContent />
    </Suspense>
  );
}
