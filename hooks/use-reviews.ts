import {
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useRef,
} from "react";
import { toast } from "@/components/ui/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { useTranslation } from "@/hooks/use-translation";
import { FormattedReview } from "@/types/store";
import { logger } from "@/lib/logger";

interface UseReviewsProps {
  storeId: number;
  refreshVersion: number;
}

interface ReviewFormData {
  rating: number;
  content: string;
  imageUrls?: string[];
}

function imageCleanupNotice(
  data: { imageCleanup?: { deferred?: boolean; count?: number } } | null,
): string {
  const cleanup = data?.imageCleanup;
  if (
    cleanup?.deferred === true &&
    Number.isSafeInteger(cleanup.count) &&
    (cleanup.count ?? 0) > 0
  ) {
    return ` 삭제한 이미지 ${cleanup.count}개의 파일 정리는 보류되었습니다.`;
  }
  return "";
}

// 같은 계정으로 돌아오더라도 이전 화면에서 시작한 저장을 이어가지 않습니다.
export function useReviewWriteSignal(storeId: number, userId?: string) {
  const signal = useRef<AbortSignal | null>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    signal.current = controller.signal;
    return () => controller.abort();
  }, [storeId, userId]);
  return signal;
}

export const useReviews = ({ storeId, refreshVersion }: UseReviewsProps) => {
  const [reviews, setReviews] = useState<FormattedReview[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const { user, loading: authLoading } = useAuth();
  const writeSignal = useReviewWriteSignal(storeId, user?.id);
  const activeRead = useRef<AbortController | null>(null);
  const pendingLikes = useRef(new Map<number, AbortController>());
  const [liking, setLiking] = useState<ReadonlySet<number>>(new Set());
  const { t } = useTranslation();

  // 리뷰 목록 조회
  const fetchReviews = useCallback(async () => {
    if (!storeId) {
      return;
    }

    activeRead.current?.abort();
    const controller = new AbortController();
    activeRead.current = controller;
    setLoading(true);
    try {
      const response = await fetch(`/api/stores/${storeId}/reviews`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (controller.signal.aborted) {
        return;
      }
      if (response.ok) {
        const data = await response.json();
        if (controller.signal.aborted) {
          return;
        }
        if (!Array.isArray(data.reviews)) {
          throw new Error("Invalid reviews");
        }
        setReviews(data.reviews);
        setLoadFailed(false);
      } else {
        logger.error("리뷰 조회 실패:", response.statusText);
        setLoadFailed(true);
      }
    } catch (error) {
      if (controller.signal.aborted) {
        return;
      }
      logger.error("리뷰 조회 오류:", error);
      setLoadFailed(true);
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [storeId]);

  // 리뷰 제출
  const submitReview = useCallback(
    async (reviewData: ReviewFormData) => {
      if (!user) {
        toast({
          title: "로그인이 필요합니다",
          description: "리뷰를 작성하려면 로그인하세요.",
          variant: "destructive",
        });
        return false;
      }

      const signal = writeSignal.current;
      if (!signal || signal.aborted) {
        return false;
      }
      setSubmitting(true);
      try {
        const response = await fetch(`/api/stores/${storeId}/reviews`, {
          method: "POST",
          signal,
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(reviewData),
        });

        const data = await response.json();
        if (signal.aborted) {
          return false;
        }
        if (response.ok && data?.success === true) {
          // 성공 메시지 표시
          toast({
            title: "리뷰가 등록되었습니다",
            description:
              "소중한 리뷰를 남겨주셔서 감사합니다." + imageCleanupNotice(data),
          });

          return true;
        } else {
          toast({
            title: "리뷰 등록 실패",
            description:
              typeof data?.error === "string"
                ? data.error
                : "리뷰 등록 중 오류가 발생했습니다.",
            variant: "destructive",
          });
          return false;
        }
      } catch (error) {
        if (signal.aborted) {
          return false;
        }
        logger.error("리뷰 제출 오류:", error);
        toast({
          title: "리뷰 등록 실패",
          description: "네트워크 오류가 발생했습니다.",
          variant: "destructive",
        });
        return false;
      } finally {
        setSubmitting(false);
      }
    },
    [user, storeId, writeSignal],
  );

  // 리뷰 수정
  const updateReview = useCallback(
    async (reviewData: ReviewFormData) => {
      if (!user) {
        toast({
          title: "로그인이 필요합니다",
          description: "리뷰를 수정하려면 로그인하세요.",
          variant: "destructive",
        });
        return false;
      }

      const signal = writeSignal.current;
      if (!signal || signal.aborted) {
        return false;
      }
      setSubmitting(true);
      try {
        const response = await fetch(`/api/stores/${storeId}/reviews`, {
          method: "POST", // API는 POST로 수정도 처리
          signal,
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(reviewData),
        });

        const data = await response.json();
        if (signal.aborted) {
          return false;
        }
        if (response.ok && data?.success === true) {
          toast({
            title: "리뷰가 수정되었습니다",
            description:
              "리뷰가 성공적으로 업데이트되었습니다." +
              imageCleanupNotice(data),
          });

          return true;
        } else {
          toast({
            title: "리뷰 수정 실패",
            description:
              typeof data?.error === "string"
                ? data.error
                : "리뷰 수정 중 오류가 발생했습니다.",
            variant: "destructive",
          });
          return false;
        }
      } catch (error) {
        if (signal.aborted) {
          return false;
        }
        logger.error("리뷰 수정 오류:", error);
        toast({
          title: "리뷰 수정 실패",
          description: "네트워크 오류가 발생했습니다.",
          variant: "destructive",
        });
        return false;
      } finally {
        setSubmitting(false);
      }
    },
    [user, storeId, writeSignal],
  );

  // 리뷰 삭제
  const deleteReview = useCallback(async () => {
    if (!user) {
      toast({
        title: "로그인이 필요합니다",
        description: "리뷰를 삭제하려면 로그인하세요.",
        variant: "destructive",
      });
      return false;
    }

    const signal = writeSignal.current;
    if (!signal || signal.aborted) {
      return false;
    }
    setSubmitting(true);
    try {
      const response = await fetch(`/api/stores/${storeId}/reviews`, {
        method: "DELETE",
        signal,
      });

      const data = await response.json();
      if (signal.aborted) {
        return false;
      }
      if (response.ok && data?.success === true) {
        toast({
          title: "리뷰가 삭제되었습니다",
          description:
            "리뷰가 성공적으로 삭제되었습니다." + imageCleanupNotice(data),
        });

        return true;
      } else {
        toast({
          title: "리뷰 삭제 실패",
          description:
            typeof data?.error === "string"
              ? data.error
              : "리뷰 삭제 중 오류가 발생했습니다.",
          variant: "destructive",
        });
        return false;
      }
    } catch (error) {
      if (signal.aborted) {
        return false;
      }
      logger.error("리뷰 삭제 오류:", error);
      toast({
        title: "리뷰 삭제 실패",
        description: "네트워크 오류가 발생했습니다.",
        variant: "destructive",
      });
      return false;
    } finally {
      setSubmitting(false);
    }
  }, [user, storeId, writeSignal]);

  // 내 리뷰 찾기
  const findMyReview = useCallback(() => {
    if (!user) {
      return null;
    }
    return reviews.find((review) => review.user.id === user.id) || null;
  }, [reviews, user]);

  // 리뷰 좋아요 토글
  const toggleLike = useCallback(
    async (reviewId: number) => {
      if (!user) {
        toast({
          title: t("login_required"),
          description: t("login_required_like"),
          variant: "destructive",
        });
        return false;
      }

      const pending = pendingLikes.current;
      if (pending.has(reviewId)) {
        return false;
      }
      const controller = new AbortController();
      pending.set(reviewId, controller);
      setLiking(new Set(pending.keys()));
      try {
        const response = await fetch(`/api/reviews/${reviewId}/like`, {
          method: "POST",
          signal: controller.signal,
        });

        if (controller.signal.aborted) {
          return false;
        }
        if (response.ok) {
          const data = await response.json();
          if (controller.signal.aborted) {
            return false;
          }
          toast({
            title: data.liked ? t("review_liked") : t("review_unliked"),
            description: data.message,
          });

          // 리뷰 목록 새로고침
          await fetchReviews();
          return true;
        } else {
          const errorData = await response.json();
          if (controller.signal.aborted) {
            return false;
          }
          toast({
            title: "오류 발생",
            description:
              errorData.error || "좋아요 처리 중 오류가 발생했습니다.",
            variant: "destructive",
          });
          return false;
        }
      } catch (error) {
        if (controller.signal.aborted) {
          return false;
        }
        logger.error("좋아요 처리 오류:", error);
        toast({
          title: t("network_error"),
          description: t("network_error"),
          variant: "destructive",
        });
        return false;
      } finally {
        if (!controller.signal.aborted) {
          pending.delete(reviewId);
          setLiking(new Set(pending.keys()));
        }
      }
    },
    [user, fetchReviews, t],
  );

  // 리뷰 신고
  const reportReview = useCallback(
    async (reviewId: number, reason: string, description?: string) => {
      if (!user) {
        toast({
          title: t("login_required"),
          description: t("login_required_report"),
          variant: "destructive",
        });
        return false;
      }

      try {
        const response = await fetch(`/api/reviews/${reviewId}/report`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ reason, description }),
        });

        if (response.ok) {
          const data = await response.json();
          toast({
            title: t("review_reported"),
            description: data.message,
          });
          return true;
        } else {
          const errorData = await response.json();
          toast({
            title: "신고 실패",
            description: errorData.error || "신고 처리 중 오류가 발생했습니다.",
            variant: "destructive",
          });
          return false;
        }
      } catch (error) {
        logger.error("신고 처리 오류:", error);
        toast({
          title: t("network_error"),
          description: t("network_error"),
          variant: "destructive",
        });
        return false;
      }
    },
    [user, t],
  );

  // 컴포넌트 마운트 시 리뷰 조회
  useEffect(() => {
    if (authLoading) {
      return;
    }
    void fetchReviews();
    return () => activeRead.current?.abort();
  }, [authLoading, fetchReviews, refreshVersion, user?.id]);

  useEffect(() => {
    const pending = pendingLikes.current;
    return () => {
      for (const controller of pending.values()) {
        controller.abort();
      }
      pending.clear();
    };
  }, [storeId, user?.id]);

  return {
    reviews,
    loading,
    loadFailed,
    submitting,
    myReview: findMyReview(),
    writeSignal,
    liking,
    actions: {
      fetchReviews,
      submitReview,
      updateReview,
      deleteReview,
      toggleLike,
      reportReview,
    },
  };
};
