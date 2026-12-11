"use client";

import React, { useState } from "react";

export default function RegisterPage() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [passwordInput, setPasswordInput] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);

  const [adminPin, setAdminPin] = useState("");
  const [carList, setCarList] = useState<string[]>([]);
  const [newCarNumber, setNewCarNumber] = useState("");
  const [isLoadingList, setIsLoadingList] = useState(false);

  // 지정차량 목록은 서버(공유 저장소)에 저장됨 - 모든 기기에서 같은 목록 사용
  const callVipApi = async (payload: Record<string, unknown>) => {
    const res = await fetch("/api/vip-cars", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error || "서버 오류가 발생했습니다.");
    }
    return data;
  };

  const handleVerifyPassword = async () => {
    if (!passwordInput) return;
    setIsVerifying(true);

    try {
      const res = await fetch("/api/verify-admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: passwordInput }),
      });
      const data = await res.json();

      if (data.success) {
        const pin = passwordInput;
        setAdminPin(pin);
        setIsAuthenticated(true);
        setPasswordInput("");
        await loadListAndMigrate(pin);
      } else {
        alert("비밀번호가 일치하지 않습니다.");
        setPasswordInput("");
      }
    } catch (e) {
      alert("서버 연결에 실패했습니다.");
    } finally {
      setIsVerifying(false);
    }
  };

  // 서버 목록 불러오기 + 이 기기에 남아있는 예전(localStorage) 목록이 있으면 서버로 이관
  const loadListAndMigrate = async (pin: string) => {
    setIsLoadingList(true);
    try {
      let localCars: string[] = [];
      try {
        const saved = localStorage.getItem("vipCars");
        if (saved) localCars = JSON.parse(saved);
      } catch (e) {
        localCars = [];
      }

      if (Array.isArray(localCars) && localCars.length > 0) {
        const data = await callVipApi({ action: "merge", pin, cars: localCars });
        setCarList(data.cars || []);
        localStorage.removeItem("vipCars");
        alert(
          `이 기기에 저장되어 있던 지정차량 ${localCars.length}대를 서버 공유 목록으로 옮겼습니다.\n이제 모든 기기에서 같은 목록이 보입니다.`
        );
      } else {
        const data = await callVipApi({ action: "list", pin });
        setCarList(data.cars || []);
      }
    } catch (e) {
      alert(e instanceof Error ? e.message : "목록을 불러오지 못했습니다.");
    } finally {
      setIsLoadingList(false);
    }
  };

  const handleAddCar = async () => {
    const trimmed = newCarNumber.trim();
    // 전체 차량번호만 허용: (지역명 2글자)? + 숫자 2~3 + 한글 1 + 숫자 4  (예: 12가3456, 123가4567, 서울12가3456)
    const fullPlate = /^([가-힣]{2})?\d{2,3}[가-힣]\d{4}$/;
    if (!fullPlate.test(trimmed)) {
      alert("전체 차량번호를 입력해주세요. (예: 12가3456)\n뒷 4자리만으로는 등록할 수 없습니다.");
      return;
    }

    if (carList.includes(trimmed)) {
      alert("이미 등록된 차량 번호입니다.");
      return;
    }

    try {
      const data = await callVipApi({ action: "add", pin: adminPin, carNo: trimmed });
      setCarList(data.cars || []);
      setNewCarNumber("");
    } catch (e) {
      alert(e instanceof Error ? e.message : "추가에 실패했습니다.");
    }
  };

  const handleDeleteCar = async (target: string) => {
    if (confirm(`[${target}] 차량을 지정 목록에서 삭제하시겠습니까?`)) {
      try {
        const data = await callVipApi({ action: "remove", pin: adminPin, carNo: target });
        setCarList(data.cars || []);
      } catch (e) {
        alert(e instanceof Error ? e.message : "삭제에 실패했습니다.");
      }
    }
  };

  return (
    <div
      style={{
        backgroundColor: "#f8f9fa",
        minHeight: "100vh",
        padding: "40px 20px",
      }}
    >
      <div style={{ maxWidth: "500px", margin: "0 auto" }}>
        <header style={{ textAlign: "center", marginBottom: "40px" }}>
          <h1
            style={{
              fontSize: "32px",
              fontWeight: "900",
              color: "#1c1e21",
              letterSpacing: "-1px",
            }}
          >
            지정 차량 관리
          </h1>
          <p style={{ color: "#6c757d", marginTop: "12px", fontSize: "16px" }}>
            특별 할인이 필요한 차량 번호를 등록하세요
          </p>
        </header>

        {/* 1. 인증 화면 (잠금 시) */}
        {!isAuthenticated ? (
          <div
            style={{
              backgroundColor: "#ffffff",
              padding: "40px 24px",
              borderRadius: "16px",
              boxShadow: "0 4px 12px rgba(0, 0, 0, 0.05)",
              border: "1px solid #e2e8f0",
              textAlign: "center",
            }}
          >
            <div style={{ fontSize: "48px", marginBottom: "16px" }}>🔒</div>
            <h2
              style={{
                fontSize: "20px",
                marginBottom: "24px",
                color: "#495057",
              }}
            >
              접근 권한이 필요합니다
            </h2>
            <input
              type="password"
              placeholder="관리자 비밀번호"
              value={passwordInput}
              onChange={(e) => setPasswordInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleVerifyPassword()}
              style={{
                width: "100%",
                padding: "16px",
                fontSize: "18px",
                borderRadius: "12px",
                border: "2px solid #dee2e6",
                outline: "none",
                textAlign: "center",
                marginBottom: "16px",
                transition: "border-color 0.2s",
              }}
              onFocus={(e) => (e.target.style.borderColor = "#1c1e21")}
              onBlur={(e) => (e.target.style.borderColor = "#dee2e6")}
            />
            <button
              onClick={handleVerifyPassword}
              disabled={isVerifying}
              style={{
                width: "100%",
                padding: "16px",
                fontSize: "18px",
                fontWeight: "bold",
                backgroundColor: isVerifying ? "#adb5bd" : "#1c1e21",
                color: "#ffffff",
                border: "none",
                borderRadius: "12px",
                cursor: isVerifying ? "wait" : "pointer",
              }}
            >
              {isVerifying ? "확인 중..." : "인증하기"}
            </button>
          </div>
        ) : (
          /* 2. 관리 화면 (인증 완료 시) */
          <div
            style={{
              backgroundColor: "#ffffff",
              padding: "24px",
              borderRadius: "16px",
              boxShadow: "0 4px 12px rgba(0, 0, 0, 0.05)",
              border: "1px solid #e2e8f0",
              animation: "fadeIn 0.3s ease-in-out",
            }}
          >
            <div style={{ display: "flex", gap: "10px", marginBottom: "20px" }}>
              <input
                type="text"
                placeholder="차량번호 전체 (예: 12가3456)"
                value={newCarNumber}
                onChange={(e) =>
                  setNewCarNumber(e.target.value.replace(/\s/g, ""))
                }
                style={{
                  flex: "1",
                  padding: "16px",
                  fontSize: "18px",
                  borderRadius: "12px",
                  border: "2px solid #dee2e6",
                  outline: "none",
                  transition: "border-color 0.2s",
                }}
                onFocus={(e) => (e.target.style.borderColor = "#1c1e21")}
                onBlur={(e) => (e.target.style.borderColor = "#dee2e6")}
                onKeyDown={(e) => e.key === "Enter" && handleAddCar()}
              />
              <button
                onClick={handleAddCar}
                style={{
                  padding: "0 24px",
                  fontSize: "18px",
                  fontWeight: "bold",
                  backgroundColor: "#1c1e21",
                  color: "#ffffff",
                  border: "none",
                  borderRadius: "12px",
                  cursor: "pointer",
                }}
              >
                추가
              </button>
            </div>

            <h2
              style={{
                fontSize: "18px",
                fontWeight: "bold",
                color: "#495057",
                marginBottom: "16px",
                borderBottom: "1px solid #e9ecef",
                paddingBottom: "12px",
              }}
            >
              등록된 차량 목록 ({carList.length}대)
            </h2>

            {isLoadingList ? (
              <div
                style={{
                  textAlign: "center",
                  padding: "30px 0",
                  color: "#adb5bd",
                }}
              >
                목록을 불러오는 중...
              </div>
            ) : carList.length === 0 ? (
              <div
                style={{
                  textAlign: "center",
                  padding: "30px 0",
                  color: "#adb5bd",
                }}
              >
                등록된 등록 차량이 없습니다.
              </div>
            ) : (
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "10px",
                }}
              >
                {carList.map((car) => (
                  <div
                    key={car}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      padding: "16px",
                      backgroundColor: "#f8f9fa",
                      borderRadius: "8px",
                      border: "1px solid #e9ecef",
                    }}
                  >
                    <span
                      style={{
                        fontSize: "20px",
                        fontWeight: "bold",
                        color: "#1c1e21",
                      }}
                    >
                      {car}
                    </span>
                    <button
                      onClick={() => handleDeleteCar(car)}
                      style={{
                        backgroundColor: "transparent",
                        color: "#fa5252",
                        border: "1px solid #fa5252",
                        padding: "6px 12px",
                        borderRadius: "6px",
                        cursor: "pointer",
                        fontWeight: "bold",
                      }}
                    >
                      삭제
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div style={{ marginTop: "30px", textAlign: "center" }}>
          <button
            onClick={() => (window.location.href = "/")}
            style={{
              background: "transparent",
              color: "#6c757d",
              border: "none",
              fontSize: "16px",
              cursor: "pointer",
              textDecoration: "underline",
            }}
          >
            메인 화면으로 돌아가기
          </button>
        </div>
      </div>
      <style
        dangerouslySetInnerHTML={{
          __html: `
        @keyframes fadeIn {
          from { opacity: 0; transform: translateY(10px); }
          to { opacity: 1; transform: translateY(0); }
        }
      `,
        }}
      />
    </div>
  );
}
