"use client";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/use-toast";
import { supabaseBrowser } from "@/lib/supabase/client";
import { claimCallback } from "@/public/auth-claim.mjs";
import {
  createPasswordRecovery,
  INVALID_RECOVERY_LINK,
  recoveryFailureMessage,
  type PasswordRecovery,
} from "@/lib/password-recovery";
import { AlertCircle, CheckCircle, Lock } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, Suspense } from "react";

const initializeRecovery = createPasswordRecovery(
  supabaseBrowser.auth,
  claimCallback,
);

function ResetPasswordContent() {
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [passwordStrength, setPasswordStrength] = useState<{
    score: number;
    message: string;
  }>({ score: 0, message: "" });
  const [recovery, setRecovery] = useState<PasswordRecovery | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const router = useRouter();
  const searchParams = useSearchParams();
  const code = searchParams.get("code");
  const flowId = searchParams.get("sb_flow_id");

  // Exchange once on arrival, never on form submission or through URL detection.
  useEffect(() => {
    let active = true;
    setRecovery(null);
    setLinkError(null);
    setError(null);
    initializeRecovery(code, flowId).then(
      (session) => {
        if (active) {
          setRecovery(session);
        }
      },
      (reason: unknown) => {
        if (active) {
          setLinkError(recoveryFailureMessage(reason));
        }
      },
    );
    return () => {
      active = false;
    };
  }, [code, flowId]);

  // 비밀번호 강도 체크
  const checkPasswordStrength = (password: string) => {
    let score = 0;
    let message = "";

    // 길이 체크
    if (password.length < 8) {
      message = "비밀번호는 최소 8자 이상이어야 합니다.";
    } else {
      score += 1;

      // 대소문자 포함 여부
      if (/[A-Z]/.test(password) && /[a-z]/.test(password)) {
        score += 1;
      }

      // 숫자 포함 여부
      if (/[0-9]/.test(password)) {
        score += 1;
      }

      // 특수문자 포함 여부
      if (/[^A-Za-z0-9]/.test(password)) {
        score += 1;
      }

      // 메시지 설정
      if (score <= 1) {
        message = "매우 약함";
      } else if (score === 2) {
        message = "약함";
      } else if (score === 3) {
        message = "보통";
      } else {
        message = "강함";
      }
    }

    setPasswordStrength({ score, message });
  };

  // 비밀번호 변경 처리
  const handleResetPassword = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    // 코드가 없으면 처리 중단
    if (!recovery) {
      setLinkError(INVALID_RECOVERY_LINK);
      setLoading(false);
      return;
    }

    // 비밀번호 일치 확인
    if (password !== confirmPassword) {
      setError("비밀번호가 일치하지 않습니다.");
      setLoading(false);
      return;
    }

    // 비밀번호 강도 확인
    if (passwordStrength.score < 3) {
      setError("더 강력한 비밀번호를 사용해주세요.");
      setLoading(false);
      return;
    }

    try {
      await recovery.updatePassword(password);

      setSuccess(true);
      toast({
        title: "비밀번호 변경 성공",
        description:
          "비밀번호가 성공적으로 변경되었습니다. 새 비밀번호로 로그인되었습니다.",
      });

      // 3초 후 홈페이지로 이동 (이미 로그인된 상태)
      setTimeout(() => {
        router.push("/");
      }, 3000);
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : "비밀번호 변경 중 오류가 발생했습니다.",
      );
      toast({
        title: "오류",
        description: "비밀번호 변경 중 오류가 발생했습니다.",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  // 비밀번호 변경시 강도 체크
  useEffect(() => {
    if (password) {
      checkPasswordStrength(password);
    } else {
      setPasswordStrength({ score: 0, message: "" });
    }
  }, [password]);

  const getStrengthColor = () => {
    switch (passwordStrength.score) {
      case 1:
        return "text-red-500";
      case 2:
        return "text-orange-500";
      case 3:
        return "text-yellow-500";
      case 4:
        return "text-green-500";
      default:
        return "text-gray-400";
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-muted/60 py-6 px-4">
      <div className="w-full max-w-md">
        <Card>
          <CardHeader className="space-y-1">
            <CardTitle className="text-2xl text-center">
              비밀번호 재설정
            </CardTitle>
            <CardDescription className="text-center">
              새로운 비밀번호를 입력해주세요.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {(linkError || error) && (
              <Alert variant="destructive">
                <AlertCircle className="h-4 w-4" />
                <AlertTitle>오류</AlertTitle>
                <AlertDescription>{linkError || error}</AlertDescription>
                {(linkError === INVALID_RECOVERY_LINK ||
                  error === INVALID_RECOVERY_LINK) && (
                  <div className="mt-3">
                    <Button
                      onClick={() => router.push("/forgot-password")}
                      variant="outline"
                      size="sm"
                    >
                      새 비밀번호 재설정 요청
                    </Button>
                  </div>
                )}
              </Alert>
            )}

            {success ? (
              <Alert className="bg-green-50 border-green-200">
                <CheckCircle className="h-4 w-4 text-green-500" />
                <AlertTitle className="text-green-700">
                  비밀번호 변경 완료
                </AlertTitle>
                <AlertDescription className="text-green-600">
                  비밀번호가 성공적으로 변경되었습니다. 새 비밀번호로
                  로그인되었습니다. 잠시 후 홈페이지로 이동합니다.
                </AlertDescription>
              </Alert>
            ) : recovery && !linkError ? (
              <form onSubmit={handleResetPassword}>
                <div className="space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="password">새 비밀번호</Label>
                    <div className="relative">
                      <Lock className="absolute left-3 top-3 h-4 w-4 text-gray-400" />
                      <Input
                        id="password"
                        type="password"
                        placeholder="새로운 비밀번호 입력"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className="pl-10"
                        required
                      />
                    </div>
                    {password && (
                      <div className="flex justify-between items-center mt-1 text-xs">
                        <div className="flex gap-1">
                          {[1, 2, 3, 4].map((score) => (
                            <div
                              key={score}
                              className={`h-1 w-5 rounded-full ${
                                passwordStrength.score >= score
                                  ? score === 1
                                    ? "bg-red-500"
                                    : score === 2
                                      ? "bg-orange-500"
                                      : score === 3
                                        ? "bg-yellow-500"
                                        : "bg-green-500"
                                  : "bg-gray-200"
                              }`}
                            />
                          ))}
                        </div>
                        <span className={getStrengthColor()}>
                          {passwordStrength.message}
                        </span>
                      </div>
                    )}
                    <p className="text-xs text-muted-foreground mt-1">
                      비밀번호는 최소 8자 이상, 대소문자, 숫자, 특수문자를
                      포함해야 합니다.
                    </p>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="confirmPassword">비밀번호 확인</Label>
                    <div className="relative">
                      <Lock className="absolute left-3 top-3 h-4 w-4 text-gray-400" />
                      <Input
                        id="confirmPassword"
                        type="password"
                        placeholder="비밀번호 확인"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        className="pl-10"
                        required
                      />
                    </div>
                    {confirmPassword && password !== confirmPassword && (
                      <p className="text-xs text-red-500 mt-1">
                        비밀번호가 일치하지 않습니다.
                      </p>
                    )}
                  </div>

                  <Button
                    type="submit"
                    className="w-full bg-primary hover:bg-primary/90"
                    disabled={loading}
                  >
                    {loading ? "비밀번호 변경 중..." : "비밀번호 변경"}
                  </Button>
                </div>
              </form>
            ) : (
              !recovery &&
              !linkError && (
                <div className="text-center text-muted-foreground">
                  비밀번호 재설정 링크를 확인 중입니다...
                </div>
              )
            )}
          </CardContent>
          <CardFooter className="flex justify-center">
            <div className="text-center text-sm text-muted-foreground mt-6">
              Refill-spot &copy; {new Date().getFullYear()}
            </div>
          </CardFooter>
        </Card>
      </div>
    </div>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-muted/60 py-6">
          Loading...
        </div>
      }
    >
      <ResetPasswordContent />
    </Suspense>
  );
}
