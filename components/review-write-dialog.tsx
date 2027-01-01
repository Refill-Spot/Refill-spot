"use client";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { useReviewWriter } from "@/hooks/use-reviews";
import type { OwnReview } from "@/lib/own-review";
import { useTranslation } from "@/hooks/use-translation";
import { uploadReviewImages } from "@/lib/image-upload";
import { shouldBeUnoptimized } from "@/lib/image-utils";
import { isValidInternalUrl } from "@/lib/utils";
import { Star, Upload, X, ImageIcon, Plus, Minus } from "lucide-react";
import Image from "next/image";
import { useState, useRef, useEffect, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Slider } from "@/components/ui/slider";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import type { Store } from "@/types/store";

interface ReviewWriteDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  storeId: number;
  storeName: string;
  refillItems: Store["refillItems"];
  existingReview: OwnReview | null | undefined;
  onReviewSubmitted?: () => void;
  onDraftChange?: (hasDraft: boolean) => void;
}

const sameChoices = (a: string[], b: string[] | undefined) =>
  a.length === (b?.length ?? 0) && a.every((value) => b?.includes(value));

export function ReviewConflictNotice({
  writer,
}: {
  writer: ReturnType<typeof useReviewWriter>;
}) {
  if (!writer.conflict) {
    return null;
  }
  const { latest, canResume, compare, checking, resume } = writer;
  return (
    <div role="alert" className="space-y-2 rounded-lg border p-3 text-sm">
      <p>
        리뷰가 변경되어 저장과 삭제를 중단했습니다. 작성 중인 내용과 사진은
        그대로 남아 있습니다.
      </p>
      <Button
        type="button"
        variant="outline"
        disabled={checking}
        onClick={compare}
      >
        {checking ? "확인 중…" : "최신 리뷰 확인"}
      </Button>
      {latest && (
        <div className="whitespace-pre-wrap break-words">
          최신 리뷰 · {latest.rating}점 · 사진 {latest.imageUrls?.length ?? 0}장
          <p>{latest.content}</p>
        </div>
      )}
      {latest === null && <p>기존 리뷰가 삭제되었습니다.</p>}
      {canResume ? (
        <>
          <p>
            아래 버튼을 누르면 위 내용을 기준으로 내 초안을 계속 편집합니다.
            저장을 누르면 최신 내용이 내 초안으로 바뀝니다.
          </p>
          <Button type="button" disabled={checking} onClick={resume}>
            최신 버전 기준으로 계속 편집
          </Button>
        </>
      ) : (
        latest !== undefined && (
          <p>
            리뷰 또는 첨부 정보가 달라졌습니다. 필요한 내용을 복사한 후 편집창을
            닫고 다시 열어 주세요.
          </p>
        )
      )}
    </div>
  );
}

export function ReviewWriteDialog({
  open,
  onOpenChange,
  storeId,
  storeName,
  refillItems,
  existingReview,
  onReviewSubmitted,
  onDraftChange,
}: ReviewWriteDialogProps) {
  const { user } = useAuth();
  const writer = useReviewWriter(storeId, user?.id, open, existingReview);
  const { writeSignal } = writer;
  const { t } = useTranslation();
  const router = useRouter();
  const [loginHref, setLoginHref] = useState(
    `/login?returnUrl=${encodeURIComponent(`/store/${storeId}`)}`,
  );
  const getLoginHref = useCallback(() => {
    const fallbackUrl = `/store/${storeId}`;
    const currentUrl =
      typeof window !== "undefined" && window.location
        ? window.location.pathname + window.location.search
        : fallbackUrl;
    const returnUrl = isValidInternalUrl(currentUrl) ? currentUrl : fallbackUrl;
    return `/login?returnUrl=${encodeURIComponent(returnUrl)}`;
  }, [storeId]);

  useEffect(() => {
    setLoginHref(getLoginHref());
  }, [getLoginHref, open]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const submissionInFlight = useRef(false);
  const uploadedImages = useRef(new Map<File, string>());
  const initializedReview = useRef<{
    storeId: number;
    reviewId: number | null;
    value: ReviewWriteDialogProps["existingReview"];
  } | null>(null);
  const modifiedMetadata = useRef(
    new Set<"keywords" | "atmosphere" | "menus">(),
  );
  const modifiedRatings = useRef(new Set<"taste" | "price" | "service">());
  const modifiedImages = useRef(false);

  const [review, setReview] = useState({
    rating: 0,
    content: "",
    imageUrls: [] as string[],
  });
  const [selectedImages, setSelectedImages] = useState<File[]>([]);
  const [imagePreviewUrls, setImagePreviewUrls] = useState<string[]>([]);
  const [selectedMenuImages, setSelectedMenuImages] = useState<File[]>([]);
  const [menuImagePreviewUrls, setMenuImagePreviewUrls] = useState<string[]>(
    [],
  );
  const [submitting, setSubmitting] = useState(false);
  const [uploadingImages, setUploadingImages] = useState(false);
  const reviewBusy = submitting || uploadingImages;

  // 새로운 상태 추가
  const [selectedKeywords, setSelectedKeywords] = useState<string[]>([]);
  const [selectedAtmosphere, setSelectedAtmosphere] = useState<string[]>([]);
  const [detailedRatings, setDetailedRatings] = useState({
    taste: 3,
    price: 3,
    service: 3,
  });
  const [selectedMenus, setSelectedMenus] = useState<string[]>([]);
  const [customMenu, setCustomMenu] = useState<string>("");
  const storeMenus = [
    ...new Set(
      (Array.isArray(refillItems) ? refillItems : [])
        .filter((item) => typeof item?.name === "string" && item.name.trim())
        .sort((a, b) => (a.order || 999) - (b.order || 999))
        .map((item) => item.name),
    ),
  ];
  const [customMenuList, setCustomMenuList] = useState<string[]>([]);
  const [customKeyword, setCustomKeyword] = useState("");
  // 등록된 메뉴가 없는 가게는 고를 메뉴가 없으므로 필수로 받지 않습니다.
  const menuMissing =
    storeMenus.length > 0 &&
    selectedMenus.length === 0 &&
    (!existingReview || modifiedMetadata.current.has("menus"));

  // 처음 연 상태와 비교하므로, 골랐다가 되돌린 값은 작성 중인 내용이 아닙니다.
  const hasDraft =
    open &&
    (review.rating !== (existingReview?.rating ?? 0) ||
      review.content.trim() !== (existingReview?.content ?? "").trim() ||
      review.imageUrls.length !== (existingReview?.imageUrls?.length ?? 0) ||
      selectedImages.length > 0 ||
      selectedMenuImages.length > 0 ||
      !!customMenu.trim() ||
      !!customKeyword.trim() ||
      !sameChoices(selectedMenus, existingReview?.menus) ||
      !sameChoices(selectedKeywords, existingReview?.keywords) ||
      !sameChoices(selectedAtmosphere, existingReview?.atmosphere) ||
      (["taste", "price", "service"] as const).some(
        (type) =>
          detailedRatings[type] !==
          (existingReview?.detailedRatings?.[type] ?? 3),
      ));
  useEffect(() => onDraftChange?.(hasDraft), [hasDraft, onDraftChange]);

  // 키워드 및 메뉴 옵션
  const restaurantKeywords = [
    "무료주차",
    "발렛주차",
    "주차불가",
    "개별룸",
    "대형룸",
    "24시간영업",
    "야외좌석(테라스)",
    "놀이방",
    "애완동물동반",
    "콜키지무료",
    "해당없음",
  ];

  const atmosphereKeywords = [
    "배달",
    "아이동반",
    "다이어트식단",
    "실버푸드",
    "아침식사",
    "점심식사",
    "저녁식사",
    "식사모임",
    "술모임",
    "차모임",
    "혼카페",
    "혼밥",
    "혼술",
    "점대",
    "회식",
    "데이트",
    "기념일",
    "가족외식",
    "간식",
  ];

  const atmosphereDescriptions = [
    "숨은맛집",
    "서민적인",
    "캐주얼한",
    "고급스러운",
    "격식있는",
    "가성비좋은",
    "푸짐한",
    "조용한",
    "시끌벅적한",
    "예쁜",
    "깔끔한",
    "이국적/이색적",
    "경관/야경이좋은",
    "지역주민이찾는",
    "핫플레이스",
  ];

  // 기존 리뷰가 있으면 초기값 설정
  useEffect(() => {
    if (!open) {
      initializedReview.current = null;
      return;
    }
    const reviewId = existingReview?.id ?? null;
    if (
      initializedReview.current?.storeId === storeId &&
      initializedReview.current.reviewId === reviewId
    ) {
      return;
    }
    initializedReview.current = { storeId, reviewId, value: existingReview };
    uploadedImages.current.clear();
    modifiedMetadata.current.clear();
    modifiedRatings.current.clear();
    modifiedImages.current = false;
    setSelectedImages([]);
    setSelectedMenuImages([]);
    setMenuImagePreviewUrls([]);
    setSelectedKeywords(existingReview?.keywords || []);
    setCustomKeyword("");
    setSelectedAtmosphere(existingReview?.atmosphere || []);
    setDetailedRatings({
      taste: existingReview?.detailedRatings?.taste ?? 3,
      price: existingReview?.detailedRatings?.price ?? 3,
      service: existingReview?.detailedRatings?.service ?? 3,
    });
    setSelectedMenus(existingReview?.menus || []);
    setCustomMenu("");
    setCustomMenuList(existingReview?.menus || []);
    if (existingReview) {
      setReview({
        rating: existingReview.rating,
        content: existingReview.content,
        imageUrls: existingReview.imageUrls || [],
      });
      setImagePreviewUrls(existingReview.imageUrls || []);
    } else {
      // 새 리뷰인 경우 초기화
      setReview({ rating: 0, content: "", imageUrls: [] });
      setSelectedImages([]);
      setImagePreviewUrls([]);
    }
  }, [existingReview, open, storeId]);

  // 모달이 닫힐 때 폼 초기화
  useEffect(() => {
    if (!open) {
      uploadedImages.current.clear();
      setReview({ rating: 0, content: "", imageUrls: [] });
      setSelectedImages([]);
      setImagePreviewUrls([]);
      setSelectedMenuImages([]);
      setMenuImagePreviewUrls([]);
      setSelectedKeywords([]);
      setCustomKeyword("");
      setSelectedAtmosphere([]);
      setDetailedRatings({ taste: 3, price: 3, service: 3 });
      setSelectedMenus([]);
      setCustomMenu("");
      setCustomMenuList([]);
    }
  }, [open]);

  // 키워드 토글 함수
  const toggleKeyword = (
    keyword: string,
    type: "restaurant" | "atmosphere",
  ) => {
    modifiedMetadata.current.add(
      type === "restaurant" ? "keywords" : "atmosphere",
    );
    if (type === "restaurant") {
      setSelectedKeywords((prev) =>
        prev.includes(keyword)
          ? prev.filter((k) => k !== keyword)
          : [...prev, keyword],
      );
    } else {
      setSelectedAtmosphere((prev) =>
        prev.includes(keyword)
          ? prev.filter((k) => k !== keyword)
          : [...prev, keyword],
      );
    }
  };

  // 세부 평점 변경 함수 (3가지 선택)
  const handleDetailedRatingChange = (
    type: "taste" | "price" | "service",
    value: number,
  ) => {
    modifiedRatings.current.add(type);
    setDetailedRatings((prev) => ({
      ...prev,
      [type]: value,
    }));
  };

  // 메뉴 토글 함수
  const toggleMenu = (menu: string) => {
    modifiedMetadata.current.add("menus");
    setSelectedMenus((prev) =>
      prev.includes(menu) ? prev.filter((m) => m !== menu) : [...prev, menu],
    );
  };

  // 커스텀 메뉴 추가
  const handleAddCustomMenu = () => {
    if (
      customMenu.trim() &&
      !customMenuList.includes(customMenu.trim()) &&
      !storeMenus.includes(customMenu.trim())
    ) {
      const newMenu = customMenu.trim();
      modifiedMetadata.current.add("menus");
      setCustomMenuList((prev) => [...prev, newMenu]);
      setSelectedMenus((prev) => [...prev, newMenu]); // 추가한 메뉴를 자동으로 선택
      setCustomMenu(""); // 입력 필드 초기화

      toast({
        title: "메뉴 추가 완료",
        description: `"${newMenu}" 메뉴가 추가되었습니다.`,
      });
    } else if (!customMenu.trim()) {
      toast({
        title: "입력 오류",
        description: "메뉴명을 입력해주세요.",
        variant: "destructive",
      });
    } else {
      toast({
        title: "중복 메뉴",
        description: "이미 목록에 있는 메뉴입니다.",
        variant: "destructive",
      });
    }
  };

  // 직접 입력한 편의시설 키워드 추가
  const handleAddCustomKeyword = () => {
    const keyword = customKeyword.trim();
    if (!keyword || selectedKeywords.includes(keyword)) {
      toast({
        title: keyword ? "중복 키워드" : "입력 오류",
        description: keyword
          ? "이미 선택한 키워드입니다."
          : "키워드를 입력해주세요.",
        variant: "destructive",
      });
      return;
    }
    toggleKeyword(keyword, "restaurant");
    setCustomKeyword("");
  };

  // 이미지 업로드
  const uploadImages = async (
    files: File[],
    signal: AbortSignal,
    owner: string,
  ): Promise<string[]> => {
    setUploadingImages(true);
    try {
      return await uploadReviewImages(
        files,
        uploadedImages.current,
        signal,
        owner,
      );
    } finally {
      setUploadingImages(false);
    }
  };

  const handleDelete = async () => {
    const signal = writeSignal.current;
    if (
      !open ||
      !existingReview ||
      !writer.canWrite ||
      !signal ||
      signal.aborted ||
      submissionInFlight.current ||
      reviewBusy ||
      !window.confirm("이 리뷰와 작성 중인 내용을 삭제하시겠습니까?")
    ) {
      return;
    }
    submissionInFlight.current = true;
    setSubmitting(true);
    try {
      if ((await writer.save(null, signal)) && !signal.aborted) {
        onOpenChange(false);
        onReviewSubmitted?.();
      }
    } finally {
      submissionInFlight.current = false;
      setSubmitting(false);
    }
  };

  // 리뷰 제출
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const signal = writeSignal.current;
    if (
      !user ||
      !signal ||
      signal.aborted ||
      submissionInFlight.current ||
      reviewBusy ||
      !writer.canWrite ||
      !initializedReview.current
    ) {
      return;
    }

    if (review.rating < 1 || review.rating > 5) {
      toast({
        title: "평점을 선택해주세요",
        description: "1점에서 5점 사이의 평점을 선택해주세요.",
        variant: "destructive",
      });
      return;
    }

    if (menuMissing) {
      toast({
        title: "메뉴를 선택해주세요",
        description: "드신 음식을 하나 이상 선택해주세요.",
        variant: "destructive",
      });
      return;
    }

    if (!review.content.trim()) {
      toast({
        title: "리뷰 내용을 입력해주세요",
        description: "방문 후기를 입력해주세요.",
        variant: "destructive",
      });
      return;
    }

    submissionInFlight.current = true;
    setSubmitting(true);

    try {
      // 새로 선택된 이미지 업로드
      let finalImageUrls = [...review.imageUrls];
      const files = [...selectedImages, ...selectedMenuImages];
      if (files.length > 0) {
        const uploadedUrls = await uploadImages(files, signal, user.id);
        if (signal.aborted) {
          return;
        }
        finalImageUrls = [...finalImageUrls, ...uploadedUrls];
      }

      const originalReview = initializedReview.current?.value;
      const finalDetailedRatings = originalReview
        ? { ...originalReview.detailedRatings }
        : { ...detailedRatings };
      modifiedRatings.current.forEach((type) => {
        finalDetailedRatings[type] = detailedRatings[type];
      });
      const saved = await writer.save(
        {
          rating: review.rating,
          content: review.content,
          ...(!originalReview ||
          originalReview.imageUrls !== undefined ||
          modifiedImages.current
            ? { imageUrls: finalImageUrls }
            : {}),
          ...(!originalReview ||
          originalReview.keywords !== undefined ||
          modifiedMetadata.current.has("keywords")
            ? { keywords: selectedKeywords }
            : {}),
          ...(!originalReview ||
          originalReview.atmosphere !== undefined ||
          modifiedMetadata.current.has("atmosphere")
            ? { atmosphere: selectedAtmosphere }
            : {}),
          ...(!originalReview ||
          originalReview.detailedRatings !== undefined ||
          modifiedRatings.current.size > 0
            ? { detailedRatings: finalDetailedRatings }
            : {}),
          ...(!originalReview ||
          originalReview.menus !== undefined ||
          modifiedMetadata.current.has("menus")
            ? { menus: selectedMenus }
            : {}),
        },
        signal,
      );
      if (!saved || signal.aborted) {
        return;
      }

      // 폼 초기화
      uploadedImages.current.clear();
      setReview({ rating: 0, content: "", imageUrls: [] });
      setSelectedImages([]);
      setImagePreviewUrls([]);
      setSelectedMenuImages([]);
      setMenuImagePreviewUrls([]);
      setSelectedKeywords([]);
      setCustomKeyword("");
      setSelectedAtmosphere([]);
      setDetailedRatings({ taste: 3, price: 3, service: 3 });
      setSelectedMenus([]);
      setCustomMenu("");
      setCustomMenuList([]);

      // 모달 닫기
      onOpenChange(false);

      // 리뷰 목록 새로고침 콜백 호출
      if (onReviewSubmitted) {
        onReviewSubmitted();
      }
    } catch (error) {
      if (signal.aborted) {
        return;
      }
      console.error("리뷰 저장 오류:", error);
      toast({
        title: "저장 실패",
        description:
          error instanceof Error
            ? error.message
            : "리뷰 저장 중 오류가 발생했습니다.",
        variant: "destructive",
      });
    } finally {
      submissionInFlight.current = false;
      setSubmitting(false);
    }
  };

  // 이미지 선택
  const handleImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    const maxImages = 5;
    const currentImageCount =
      review.imageUrls.length +
      selectedImages.length +
      selectedMenuImages.length;

    if (currentImageCount + files.length > maxImages) {
      toast({
        title: "이미지 개수 초과",
        description: `이미지는 최대 ${maxImages}개까지 첨부할 수 있습니다.`,
        variant: "destructive",
      });
      return;
    }

    // 파일 검증
    const validFiles = files.filter((file) => {
      const maxSize = 5 * 1024 * 1024; // 5MB
      const allowedTypes = [
        "image/jpeg",
        "image/jpg",
        "image/png",
        "image/webp",
      ];

      if (!allowedTypes.includes(file.type)) {
        toast({
          title: "지원하지 않는 파일 형식",
          description: "JPG, PNG, WebP 형식의 이미지만 업로드할 수 있습니다.",
          variant: "destructive",
        });
        return false;
      }

      if (file.size > maxSize) {
        toast({
          title: "파일 크기 초과",
          description: "각 이미지는 5MB 이하여야 합니다.",
          variant: "destructive",
        });
        return false;
      }

      return true;
    });

    if (validFiles.length > 0) {
      modifiedImages.current = true;
      setSelectedImages((prev) => [...prev, ...validFiles]);

      // 미리보기 URL 생성
      const newPreviewUrls = validFiles.map((file) => writer.preview(file));
      setImagePreviewUrls((prev) => [...prev, ...newPreviewUrls]);
    }

    // 파일 입력 초기화
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  // 메뉴 이미지 선택
  const handleMenuImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    const maxImages = 5;

    if (
      review.imageUrls.length +
        selectedImages.length +
        selectedMenuImages.length +
        files.length >
      maxImages
    ) {
      toast({
        title: "이미지 개수 초과",
        description: `이미지는 최대 ${maxImages}개까지 첨부할 수 있습니다.`,
        variant: "destructive",
      });
      return;
    }

    // 파일 검증
    const validFiles = files.filter((file) => {
      const maxSize = 5 * 1024 * 1024; // 5MB
      const allowedTypes = [
        "image/jpeg",
        "image/jpg",
        "image/png",
        "image/webp",
      ];

      if (!allowedTypes.includes(file.type)) {
        toast({
          title: "지원하지 않는 파일 형식",
          description: "JPG, PNG, WebP 형식의 이미지만 업로드할 수 있습니다.",
          variant: "destructive",
        });
        return false;
      }

      if (file.size > maxSize) {
        toast({
          title: "파일 크기 초과",
          description: "각 이미지는 5MB 이하여야 합니다.",
          variant: "destructive",
        });
        return false;
      }

      return true;
    });

    if (validFiles.length > 0) {
      modifiedImages.current = true;
      setSelectedMenuImages((prev) => [...prev, ...validFiles]);

      // 미리보기 URL 생성
      const newPreviewUrls = validFiles.map((file) => writer.preview(file));
      setMenuImagePreviewUrls((prev) => [...prev, ...newPreviewUrls]);
    }
    e.target.value = "";
  };

  // 이미지 제거
  const handleImageRemove = (index: number) => {
    modifiedImages.current = true;
    const totalExistingImages = review.imageUrls.length;

    if (index < totalExistingImages) {
      // 기존 이미지 제거
      const newImageUrls = [...review.imageUrls];
      newImageUrls.splice(index, 1);
      setReview((prev) => ({ ...prev, imageUrls: newImageUrls }));
    } else {
      // 새로 선택된 이미지 제거
      const selectedIndex = index - totalExistingImages;
      const newSelectedImages = [...selectedImages];
      newSelectedImages.splice(selectedIndex, 1);
      setSelectedImages(newSelectedImages);

      // 미리보기 URL 정리
      writer.releasePreview(imagePreviewUrls[index]);
    }

    // 미리보기 URL 업데이트
    const newPreviewUrls = [...imagePreviewUrls];
    newPreviewUrls.splice(index, 1);
    setImagePreviewUrls(newPreviewUrls);
  };

  // 메뉴 이미지 제거
  const handleMenuImageRemove = (index: number) => {
    modifiedImages.current = true;
    const newSelectedImages = [...selectedMenuImages];
    newSelectedImages.splice(index, 1);
    setSelectedMenuImages(newSelectedImages);

    // 미리보기 URL 정리
    writer.releasePreview(menuImagePreviewUrls[index]);
    const newPreviewUrls = [...menuImagePreviewUrls];
    newPreviewUrls.splice(index, 1);
    setMenuImagePreviewUrls(newPreviewUrls);
  };

  // 평점에 따른 색상
  const getRatingColor = (rating: number) => {
    if (rating >= 4.5) {
      return "text-green-600";
    }
    if (rating >= 3.5) {
      return "text-yellow-600";
    }
    if (rating >= 2.5) {
      return "text-orange-600";
    }
    return "text-red-600";
  };

  if (!user) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle>로그인이 필요합니다</DialogTitle>
            <DialogDescription>
              리뷰를 작성하려면 먼저 로그인해주세요.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              취소
            </Button>
            <Button
              asChild
              className="bg-primary hover:bg-primary/90 text-white"
            >
              <Link
                href={loginHref}
                onNavigate={(event) => {
                  event.preventDefault();
                  router.push(getLoginHref());
                }}
              >
                로그인하기
              </Link>
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!submissionInFlight.current) {
          onOpenChange(nextOpen);
        }
      }}
    >
      <DialogContent className="sm:max-w-[600px] max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Star className="h-5 w-5 text-primary" />
            {existingReview ? "리뷰 수정" : "리뷰 작성"}
          </DialogTitle>
          <DialogDescription>
            <span className="font-semibold text-foreground">{storeName}</span>에
            대한 솔직한 리뷰를 남겨주세요.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-6">
          {/* 전체적으로 어떠셨나요? */}
          <div>
            <h3 className="text-xl font-bold text-center mb-2">
              전체적으로 어떠셨나요?
            </h3>
            <p className="text-center text-muted-foreground mb-6">
              별점을 선택해주세요
            </p>

            <div className="flex justify-center items-center gap-2 mb-6">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  setReview({
                    ...review,
                    rating: Math.max(1, review.rating - 1),
                  })
                }
                disabled={reviewBusy || review.rating <= 1}
              >
                <Minus className="h-4 w-4" />
              </Button>

              <div className="flex gap-1 mx-4">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    onClick={() => setReview({ ...review, rating: star })}
                    disabled={reviewBusy}
                    className="focus:outline-none hover:scale-110 transition-transform duration-200"
                  >
                    <Star
                      className={`h-10 w-10 ${
                        star <= review.rating
                          ? "fill-yellow-400 text-yellow-400"
                          : "fill-gray-200 text-gray-200"
                      } transition-colors duration-200`}
                    />
                  </button>
                ))}
              </div>

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  setReview({
                    ...review,
                    rating: Math.min(5, review.rating + 1),
                  })
                }
                disabled={reviewBusy || review.rating >= 5}
              >
                <Plus className="h-4 w-4" />
              </Button>
            </div>
          </div>

          {/* 항목별 평점 */}
          <div className="bg-muted/50 rounded-xl p-6">
            <h3 className="text-xl font-semibold mb-4 text-foreground">
              항목별 평점 <span className="text-muted-foreground text-sm">(필수)</span>
            </h3>

            <div className="space-y-6">
              {/* 맛 */}
              <div>
                <label className="font-medium mb-3 block">맛</label>
                <div className="flex gap-2">
                  {[
                    { value: 2, label: "부족" },
                    { value: 3, label: "보통" },
                    { value: 4, label: "좋음" },
                  ].map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() =>
                        handleDetailedRatingChange("taste", option.value)
                      }
                      disabled={reviewBusy}
                      className={`flex-1 py-2 px-3 rounded-lg border text-sm font-medium transition-colors ${
                        detailedRatings.taste === option.value
                          ? "bg-orange-50 border-primary text-primary"
                          : "bg-white border-input text-foreground hover:border-gray-400"
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* 가격 */}
              <div>
                <label className="font-medium mb-3 block">가격</label>
                <div className="flex gap-2">
                  {[
                    { value: 2, label: "불만" },
                    { value: 3, label: "보통" },
                    { value: 4, label: "만족" },
                  ].map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() =>
                        handleDetailedRatingChange("price", option.value)
                      }
                      disabled={reviewBusy}
                      className={`flex-1 py-2 px-3 rounded-lg border text-sm font-medium transition-colors ${
                        detailedRatings.price === option.value
                          ? "bg-orange-50 border-primary text-primary"
                          : "bg-white border-input text-foreground hover:border-gray-400"
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* 응대 */}
              <div>
                <label className="font-medium mb-3 block">응대</label>
                <div className="flex gap-2">
                  {[
                    { value: 2, label: "불친절" },
                    { value: 3, label: "보통" },
                    { value: 4, label: "친절함" },
                  ].map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() =>
                        handleDetailedRatingChange("service", option.value)
                      }
                      disabled={reviewBusy}
                      className={`flex-1 py-2 px-3 rounded-lg border text-sm font-medium transition-colors ${
                        detailedRatings.service === option.value
                          ? "bg-orange-50 border-primary text-primary"
                          : "bg-white border-input text-foreground hover:border-gray-400"
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* 어떤 음식을 드셨나요? */}
          <div className="border-t pt-6">
            <h3 className="text-xl font-semibold mb-4 text-foreground">
              어떤 음식을 드셨나요?{" "}
              <span className="text-muted-foreground text-sm">(복수 선택 가능)</span>
            </h3>

            <div className="space-y-3">
              {/* 가게 메뉴 */}
              {storeMenus.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  이 가게는 등록된 메뉴가 없습니다. 드신 음식이 있으면 아래에
                  직접 입력해주세요.
                </p>
              )}
              {storeMenus.map((menu) => (
                <div
                  key={menu}
                  className="flex items-center space-x-3 p-3 border rounded-lg hover:bg-muted/50"
                >
                  <Checkbox
                    id={menu}
                    checked={selectedMenus.includes(menu)}
                    disabled={reviewBusy}
                    onCheckedChange={() => toggleMenu(menu)}
                  />
                  <Label htmlFor={menu} className="flex-1 cursor-pointer">
                    {menu}
                  </Label>
                </div>
              ))}

              {/* 커스텀 추가된 메뉴들 */}
              {customMenuList
                .filter((menu) => !storeMenus.includes(menu))
                .map((menu) => (
                  <div
                    key={`custom-${menu}`}
                    className="flex items-center space-x-3 p-3 border rounded-lg hover:bg-muted/50 bg-blue-50"
                  >
                    <Checkbox
                      id={`custom-${menu}`}
                      checked={selectedMenus.includes(menu)}
                      disabled={reviewBusy}
                      onCheckedChange={() => toggleMenu(menu)}
                    />
                    <Label
                      htmlFor={`custom-${menu}`}
                      className="flex-1 cursor-pointer"
                    >
                      {menu}{" "}
                      <span className="text-xs text-primary">(추가됨)</span>
                    </Label>
                  </div>
                ))}
            </div>

            {/* 선택된 메뉴 표시 */}
            {selectedMenus.length > 0 && (
              <div className="mt-4 p-3 bg-blue-50 rounded-lg">
                <p className="text-sm font-medium text-blue-800 mb-2">
                  선택한 메뉴 ({selectedMenus.length}개):
                </p>
                <div className="flex flex-wrap gap-2">
                  {selectedMenus.map((menu) => (
                    <span
                      key={menu}
                      className="inline-flex items-center px-2 py-1 bg-blue-100 text-blue-800 text-xs rounded-full"
                    >
                      {menu}
                      <button
                        type="button"
                        onClick={() => toggleMenu(menu)}
                        disabled={reviewBusy}
                        className="ml-1 hover:bg-primary/10 rounded-full p-1"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="mt-4">
              <p className="mb-2 font-medium">
                주문했던 메뉴가 없다면 직접 추가해보세요!
              </p>
              <div className="flex gap-2">
                <Input
                  placeholder="메뉴명 직접 입력"
                  value={customMenu}
                  disabled={reviewBusy}
                  onChange={(e) => setCustomMenu(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      if (!e.nativeEvent?.isComposing) {
                        handleAddCustomMenu();
                      }
                    }
                  }}
                  className="flex-1"
                />
                <Button
                  type="button"
                  className="bg-primary text-primary-foreground hover:bg-primary/90"
                  onClick={handleAddCustomMenu}
                  disabled={reviewBusy}
                >
                  추가
                </Button>
              </div>
            </div>
          </div>

          {/* 방문 후기 */}
          <div className="border-t pt-6">
            <div className="mb-4">
              <h3 className="text-xl font-semibold text-foreground">
                방문 후기 <span className="text-muted-foreground text-sm">(필수)</span>
              </h3>
            </div>

            <div className="bg-muted/50 rounded-lg p-4 mb-4">
              <p className="text-sm text-muted-foreground mb-4">
                음식, 서비스, 분위기, 위생상태 등의 방문 경험을 적어주세요.
              </p>
              <Textarea
                className="w-full p-3 border rounded-md focus:ring-2 focus:ring-blue-500 focus:border-transparent min-h-[120px] bg-white"
                placeholder="가게에 대한 솔직한 리뷰를 작성해주세요..."
                value={review.content}
                onChange={(e) =>
                  setReview({ ...review, content: e.target.value })
                }
                disabled={reviewBusy}
                required
              />
              <div className="flex justify-between items-center mt-2">
                <div className="flex items-center text-xs text-muted-foreground">
                  <span className="w-4 h-4 rounded-full bg-primary text-primary-foreground text-xs flex items-center justify-center mr-1">
                    i
                  </span>
                  {review.content.length}/1000자
                </div>
              </div>
            </div>
          </div>

          {/* 편의시설 키워드 */}
          <div className="bg-muted/50 rounded-xl p-4">
            <h3 className="text-xl font-semibold mb-3 text-foreground">
              이 식당은 어떤 <span className="text-primary">편의시설</span>이
              있었나요? (복수 선택 가능)
            </h3>
            <div className="flex flex-wrap gap-2">
              {[
                ...restaurantKeywords,
                ...selectedKeywords.filter(
                  (keyword) => !restaurantKeywords.includes(keyword),
                ),
              ].map((keyword) => (
                <button
                  key={keyword}
                  type="button"
                  className={`px-4 py-2 rounded-full text-sm border transition-colors ${
                    selectedKeywords.includes(keyword)
                      ? "bg-blue-100 text-blue-800 border-blue-300"
                      : "bg-white text-muted-foreground border-input hover:bg-muted/50"
                  }`}
                  onClick={() => toggleKeyword(keyword, "restaurant")}
                  disabled={reviewBusy}
                >
                  {keyword}
                </button>
              ))}
            </div>
            <div className="mt-4">
              <Input
                placeholder="위 항목에 없는 키워드 직접 입력"
                aria-label="편의시설 키워드 직접 입력"
                value={customKeyword}
                disabled={reviewBusy}
                onChange={(e) => setCustomKeyword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    // 한글 조합을 끝내는 Enter에는 추가하지 않습니다.
                    if (!e.nativeEvent?.isComposing) {
                      handleAddCustomKeyword();
                    }
                  }
                }}
                className="w-full"
              />
              <Button
                type="button"
                className="mt-2 bg-primary text-primary-foreground hover:bg-primary/90"
                onClick={handleAddCustomKeyword}
                disabled={reviewBusy}
              >
                추가
              </Button>
            </div>
          </div>

          {/* 음식점 키워드 */}
          <div>
            <h3 className="text-xl font-semibold mb-3 text-foreground">
              이 식당은 어떤 <span className="text-primary">방문목적</span>에
              적합한가요? (복수 선택 가능)
            </h3>
            <div className="flex flex-wrap gap-2 mb-4">
              {atmosphereKeywords.map((keyword) => (
                <button
                  key={keyword}
                  type="button"
                  className={`px-4 py-2 rounded-full text-sm border transition-colors ${
                    selectedAtmosphere.includes(keyword)
                      ? "bg-blue-100 text-blue-800 border-blue-300"
                      : "bg-white text-muted-foreground border-input hover:bg-muted/50"
                  }`}
                  onClick={() => toggleKeyword(keyword, "atmosphere")}
                  disabled={reviewBusy}
                >
                  {keyword}
                </button>
              ))}
            </div>

            <h4 className="text-base font-semibold mb-3 text-foreground">
              이 식당의 <span className="text-primary">분위기</span>를
              선택해주세요. (복수 선택 가능)
            </h4>
            <div className="flex flex-wrap gap-2">
              {atmosphereDescriptions.map((desc) => (
                <button
                  key={desc}
                  type="button"
                  className={`px-4 py-2 rounded-full text-sm border transition-colors ${
                    selectedAtmosphere.includes(desc)
                      ? "bg-pink-100 text-pink-800 border-pink-300"
                      : "bg-white text-muted-foreground border-input hover:bg-muted/50"
                  }`}
                  onClick={() => toggleKeyword(desc, "atmosphere")}
                  disabled={reviewBusy}
                >
                  {desc}
                </button>
              ))}
            </div>
          </div>

          {/* 음식·인테리어·외관 사진 섹션 */}
          <div className="border-t pt-6">
            <div className="mb-4">
              <h3 className="text-xl font-semibold text-foreground">
                음식·인테리어·외관 사진{" "}
                <span className="text-muted-foreground text-sm">(선택)</span>
              </h3>
            </div>

            <div className="border-2 border-dashed border-input rounded-lg p-6 text-center mb-4">
              <div className="flex flex-col items-center">
                <ImageIcon className="h-12 w-12 text-muted-foreground mb-2" />
                <p className="text-muted-foreground mb-1">
                  본인이 직접 촬영하지 않은 사진
                </p>
                <p className="text-sm text-muted-foreground mb-4">
                  1000*1000 미만 해상도의 사진은 등록없이 삭제될 수 있습니다.
                </p>
                <Input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/jpg,image/png,image/webp"
                  multiple
                  onChange={handleImageSelect}
                  disabled={reviewBusy}
                  className="hidden"
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={reviewBusy}
                >
                  <Upload className="h-4 w-4 mr-2" />
                  이미지 선택
                </Button>
              </div>
            </div>

            {imagePreviewUrls.length > 0 && (
              <div className="flex flex-wrap gap-2 mb-4">
                {imagePreviewUrls.map((url, index) => (
                  <div key={index} className="relative group">
                    <Image
                      src={url}
                      alt={`미리보기 ${index + 1}`}
                      width={100}
                      height={100}
                      className="object-cover rounded-lg border border-border"
                      unoptimized={shouldBeUnoptimized(100, 100, url)}
                    />
                    <button
                      type="button"
                      onClick={() => handleImageRemove(index)}
                      disabled={reviewBusy}
                      className="absolute -top-2 -right-2 bg-red-500 text-white rounded-full p-1 opacity-0 group-hover:opacity-100 transition-opacity"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 메뉴판·영업시간·주차 사진 섹션 */}
          <div className="border-t pt-6">
            <div className="mb-4">
              <h3 className="text-xl font-semibold text-foreground">
                메뉴판·영업시간·주차 사진{" "}
                <span className="text-muted-foreground text-sm">(선택)</span>
              </h3>
            </div>

            <div className="border-2 border-dashed border-input rounded-lg p-6 text-center mb-4">
              <div className="flex flex-col items-center">
                <ImageIcon className="h-12 w-12 text-muted-foreground mb-2" />
                <p className="text-muted-foreground mb-1">
                  본인이 직접 촬영하지 않은 사진
                </p>
                <p className="text-sm text-muted-foreground mb-4">
                  1000*1000 미만의 사진은 등록없이 삭제될 수 있습니다.
                </p>
                <Input
                  type="file"
                  accept="image/jpeg,image/jpg,image/png,image/webp"
                  multiple
                  onChange={handleMenuImageSelect}
                  disabled={reviewBusy}
                  className="hidden"
                  id="menu-images"
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    document.getElementById("menu-images")?.click()
                  }
                  disabled={reviewBusy}
                >
                  <Upload className="h-4 w-4 mr-2" />
                  이미지 선택
                </Button>
              </div>
            </div>

            {menuImagePreviewUrls.length > 0 && (
              <div className="flex flex-wrap gap-2 mb-4">
                {menuImagePreviewUrls.map((url, index) => (
                  <div key={index} className="relative group">
                    <Image
                      src={url}
                      alt={`메뉴 미리보기 ${index + 1}`}
                      width={100}
                      height={100}
                      className="object-cover rounded-lg border border-border"
                      unoptimized={shouldBeUnoptimized(100, 100, url)}
                    />
                    <button
                      type="button"
                      onClick={() => handleMenuImageRemove(index)}
                      disabled={reviewBusy}
                      className="absolute -top-2 -right-2 bg-red-500 text-white rounded-full p-1 opacity-0 group-hover:opacity-100 transition-opacity"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <ReviewConflictNotice writer={writer} />
          {existingReview && (
            <Button
              type="button"
              variant="outline"
              className="text-red-600"
              disabled={reviewBusy || !writer.canWrite}
              onClick={handleDelete}
            >
              리뷰 삭제
            </Button>
          )}

          {/* 액션 버튼 */}
          <div className="flex gap-3 pt-4">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={submitting || uploadingImages}
              className="flex-1"
            >
              취소
            </Button>
            <Button
              type="submit"
              className="flex-1 bg-primary text-primary-foreground hover:bg-primary/90"
              disabled={
                reviewBusy ||
                !writer.canWrite ||
                menuMissing ||
                review.rating === 0
              }
            >
              {submitting || uploadingImages
                ? uploadingImages
                  ? "업로드 중..."
                  : "저장 중..."
                : existingReview
                  ? "수정 완료"
                  : "평가 완료"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
