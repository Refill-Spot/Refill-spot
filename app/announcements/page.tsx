"use client";

import { BrandMark } from "@/components/brand-mark";
import { useAnnouncements } from "@/hooks/use-announcements";
import { useTranslation } from "@/hooks/use-translation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Pagination } from "@/components/ui/pagination";
import { CalendarDays, User, AlertCircle, Home, Map } from "lucide-react";
import Link from "next/link";
import { format } from "date-fns";
import { ko } from "date-fns/locale";

export default function AnnouncementsPage() {
  const { t } = useTranslation();
  const { announcements, loading, error, pagination, setParams, refetch } =
    useAnnouncements({
      page: 1,
      limit: 10,
    });

  const handlePageChange = (page: number) => {
    setParams({ page, limit: 10 });
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const formatDate = (dateString: string) => {
    try {
      return format(new Date(dateString), "yyyy년 MM월 dd일", { locale: ko });
    } catch {
      return dateString;
    }
  };

  const truncateContent = (content: string, maxLength: number = 150) => {
    if (content.length <= maxLength) {
      return content;
    }
    return content.substring(0, maxLength) + "...";
  };

  if (loading && announcements.length === 0) {
    return (
      <div className="container mx-auto px-4 py-6">
        <div className="max-w-4xl mx-auto">
          <div className="mb-6">
            <Skeleton className="h-8 w-48 mb-2" />
            <Skeleton className="h-4 w-96" />
          </div>
          <div className="space-y-4">
            {[...Array(5)].map((_, i) => (
              <Card key={i}>
                <CardHeader>
                  <div className="flex items-start justify-between">
                    <div className="flex-1">
                      <Skeleton className="h-6 w-3/4 mb-2" />
                      <div className="flex items-center gap-4 text-sm">
                        <Skeleton className="h-4 w-24" />
                        <Skeleton className="h-4 w-32" />
                      </div>
                    </div>
                    <Skeleton className="h-6 w-16" />
                  </div>
                </CardHeader>
                <CardContent>
                  <Skeleton className="h-4 w-full mb-2" />
                  <Skeleton className="h-4 w-2/3" />
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="container mx-auto px-4 py-6">
        <div className="max-w-4xl mx-auto">
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
          <div className="mt-4 text-center">
            <Button onClick={refetch} variant="outline">
              다시 시도
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-muted/50">
      <div className="container mx-auto px-4 py-6">
        <div className="max-w-4xl mx-auto">
          {/* 상단 네비게이션 */}
          <div className="mb-6">
            <div className="flex items-center justify-between mb-4">
              <Button
                variant="ghost"
                asChild
                className="px-2 text-foreground hover:bg-muted"
              >
                <Link href="/map">
                  <Home className="h-4 w-4" />
                  지도로 돌아가기
                </Link>
              </Button>
              <nav className="text-sm text-muted-foreground">
                <Link
                  href="/map"
                  className="hover:text-primary transition-colors"
                >
                  홈
                </Link>
                <span className="mx-2">/</span>
                <span className="text-foreground">공지사항</span>
              </nav>
            </div>
          </div>

          {/* 헤더 */}
          <div className="mb-6 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1">
            <div className="row-span-2 flex items-center justify-center">
              <BrandMark size={44} />
            </div>
            <h1 className="text-2xl font-bold text-foreground">공지사항</h1>
            <p className="text-sm text-muted-foreground">
              리필스팟의 최신 소식과 중요한 공지사항을 확인하세요
            </p>
          </div>

          {/* 공지사항 목록 */}
          {announcements.length === 0 ? (
            <div className="text-center py-6">
              <div className="inline-flex items-center justify-center w-20 h-20 bg-primary/10 rounded-full mb-4">
                <AlertCircle className="h-10 w-10 text-primary" />
              </div>
              <div className="text-sm text-muted-foreground mb-4">
                공지사항이 없습니다.
              </div>
              <Button
                onClick={refetch}
                variant="outline"
                className="border-primary text-primary hover:bg-primary hover:text-primary-foreground"
              >
                새로고침
              </Button>
            </div>
          ) : (
            <div className="divide-y overflow-hidden rounded-xl border bg-card">
              {announcements.map((announcement) => (
                <Card
                  key={announcement.id}
                  className="rounded-none border-0 transition-colors hover:bg-muted/40"
                >
                  <CardHeader className="pb-3">
                    <div className="flex items-start justify-between">
                      <div className="flex-1">
                        <div className="mb-2 flex items-start gap-2">
                          <CardTitle className="text-base sm:text-xl">
                            <Link
                              className="hover:underline hover:underline-offset-4"
                              href={`/announcements/${announcement.id}`}
                            >
                              {announcement.title}
                            </Link>
                          </CardTitle>
                          {announcement.is_important && (
                            <Badge className="shrink-0 whitespace-nowrap bg-destructive text-destructive-foreground text-xs border-0">
                              중요
                            </Badge>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
                          <div className="flex items-center gap-1">
                            <User className="h-4 w-4" />
                            {announcement.profiles?.username || "관리자"}
                          </div>
                          {announcement.published_at && (
                            <div className="flex items-center gap-1">
                              <CalendarDays className="h-4 w-4" />
                              {formatDate(announcement.published_at)}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent className="pt-0 md:flex md:items-baseline md:justify-between md:gap-6">
                    <p className="mb-1 min-w-0 text-sm leading-relaxed text-muted-foreground sm:text-base md:mb-0">
                      {truncateContent(announcement.content)}
                    </p>
                    <Button
                      asChild
                      variant="link"
                      size="sm"
                      className="shrink-0 px-0 font-semibold"
                    >
                      <Link href={`/announcements/${announcement.id}`}>
                        자세히 보기
                      </Link>
                    </Button>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}

          {/* 페이지네이션 */}
          {pagination.totalPages > 1 && (
            <div className="mt-6 flex flex-wrap justify-center">
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handlePageChange(pagination.page - 1)}
                  disabled={pagination.page <= 1}
                  className="border-primary text-primary hover:bg-primary hover:text-primary-foreground disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:text-primary"
                >
                  이전
                </Button>

                <div className="flex items-center gap-1">
                  {/* 페이지 번호 표시 */}
                  {Array.from(
                    { length: Math.min(5, pagination.totalPages) },
                    (_, i) => {
                      const startPage = Math.max(1, pagination.page - 2);
                      const pageNumber = startPage + i;

                      if (pageNumber > pagination.totalPages) {
                        return null;
                      }

                      return (
                        <Button
                          key={pageNumber}
                          variant={
                            pageNumber === pagination.page
                              ? "default"
                              : "outline"
                          }
                          size="sm"
                          onClick={() => handlePageChange(pageNumber)}
                          className={
                            pageNumber === pagination.page
                              ? "bg-primary text-primary-foreground border-0"
                              : "border-primary text-primary hover:bg-primary hover:text-primary-foreground"
                          }
                        >
                          {pageNumber}
                        </Button>
                      );
                    },
                  )}
                </div>

                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handlePageChange(pagination.page + 1)}
                  disabled={pagination.page >= pagination.totalPages}
                  className="border-primary text-primary hover:bg-primary hover:text-primary-foreground disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:text-primary"
                >
                  다음
                </Button>
              </div>
            </div>
          )}

          {/* 페이지 정보 */}
          {announcements.length > 0 && (
            <div className="mt-4 text-center text-sm text-muted-foreground">
              전체 {pagination.total}개 중{" "}
              {(pagination.page - 1) * pagination.limit + 1}~
              {Math.min(pagination.page * pagination.limit, pagination.total)}개
              표시
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
