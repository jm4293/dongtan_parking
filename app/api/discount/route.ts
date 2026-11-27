import { NextResponse } from 'next/server';
import { createHash } from 'crypto';

const AMANO_URL = "https://a00887.parkingweb.kr";

// 사이트는 sha256(비밀번호)를 userPwd로 요구한다. 환경변수가 평문이면 여기서 해시한다.
function toHashedPwd(raw: string): string {
  return /^[0-9a-f]{64}$/i.test(raw) ? raw : createHash('sha256').update(raw).digest('hex');
}

type DiscountRequest = {
  carId: string;
  targetHours: number; 
};

export async function POST(request: Request) {
  try {
    const { carId, targetHours } = await request.json();

    if (!carId || !targetHours) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
    }

    const userId = process.env.AMANO_USER_ID;
    const userPwd = process.env.AMANO_USER_PW;

    if (!userId || !userPwd) {
      return NextResponse.json({ error: "서버 환경설정에 계정 정보가 없습니다." }, { status: 500 });
    }

    // 1. 로그인하여 JSESSIONID 확보 (사이트와 동일하게 sha256 해시 + ajax 헤더 전송)
    const loginParams = new URLSearchParams();
    loginParams.append('referer', '');
    loginParams.append('userId', userId);
    loginParams.append('userPwd', toHashedPwd(userPwd));

    const loginRes = await fetch(`${AMANO_URL}/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'amano_http_ajax': 'true',
        'ajax': 'true'
      },
      body: loginParams.toString(),
      redirect: 'manual'
    });

    if (loginRes.status >= 400) {
      const loginErr = (await loginRes.text()).slice(0, 200);
      return NextResponse.json({ error: `주차 사이트 로그인 실패 (${loginRes.status}): ${loginErr}` }, { status: 502 });
    }

    const setCookieHeader = loginRes.headers.getSetCookie();
    let jsessionId = '';
    for (const cookie of setCookieHeader) {
      if (cookie.includes('JSESSIONID')) {
        jsessionId = cookie.split(';')[0];
        break;
      }
    }

    if (!jsessionId) {
       return NextResponse.json({ error: "AMANO 로그인에 실패했습니다." }, { status: 401 });
    }

    // 2. 할인권 상태 조회 (기등록 쿠폰 및 쿠폰 ID 확보)
    // ATS3000-20260212 업데이트 이후 사이트와 동일하게 startDate(전일 기준)를 함께 전송한다.
    const searchDate = new Date();
    searchDate.setHours(searchDate.getHours() + 9); // UTC -> KST
    searchDate.setDate(searchDate.getDate() - 1);
    const startDate = searchDate.getFullYear().toString()
      + (searchDate.getMonth() + 1).toString().padStart(2, '0')
      + searchDate.getDate().toString().padStart(2, '0');

    const getDiscountParams = new URLSearchParams();
    getDiscountParams.append('id', carId);
    getDiscountParams.append('member_id', userId);
    getDiscountParams.append('startDate', startDate);

    const detailRes = await fetch(`${AMANO_URL}/discount/registration/getForDiscount`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'amano_http_ajax': 'true',
        'ajax': 'true',
        'Cookie': jsessionId
      },
      body: getDiscountParams.toString()
    });

    const detailData = await detailRes.json();
    
    // 이 차에 어떤 할인권이 적용되었는지 검사 (배열 구조 기준)
    // parkVisitCar는 이미 등록된 쿠폰 배열 (다른 사업장 등 전체 내역)
    const appliedCoupons = detailData.parkVisitCar || [];

    // 쿠폰 이름에서 시간을 숫자로 읽는다. 이름 표기(띄어쓰기·"(A)" 등)가 바뀌어도 동작하도록
    // 글자 일치가 아니라 "N시간(30분)" 패턴으로 해석한다.
    // 예: "2시간 30분 할인(A)"→2.5, "2시간30분할인"→2.5, "30분 할인"→0.5, "1시간 무료(A)"→1(무료)
    const parseCouponHours = (name: string): number | null => {
      const norm = (name || '').replace(/\s+/g, '');
      const m = norm.match(/(\d+)시간(?:(30)분)?/);
      if (m) return parseInt(m[1], 10) + (m[2] ? 0.5 : 0);
      if (/30분/.test(norm)) return 0.5;
      return null;
    };
    const isFreeCouponName = (name: string): boolean => (name || '').replace(/\s+/g, '').includes('무료');

    const hasFree1Hr = appliedCoupons.some((coupon: any) => coupon.discount_name && isFreeCouponName(coupon.discount_name));

    // 등록할 수 있는 모든 쿠폰 목록 (시간·가격 해석 포함)
    // "N시간 관리" 같은 건물 관리용 쿠폰이 섞여 올 수 있으므로 이름에 "할인" 또는 "무료"가 있는 것만 쓴다.
    const availableCoupons = (detailData.listDiscountType || [])
      .map((c: any) => ({
        ...c,
        normName: String(c.discount_name || '').replace(/\s+/g, ''),
        parsedHours: parseCouponHours(c.discount_name),
        parsedPrice: Number(c.discount_price) || 0,
        parsedFree: isFreeCouponName(c.discount_name),
      }))
      .filter((c: any) => c.parsedHours != null && (c.normName.includes('할인') || c.normName.includes('무료')));

    let requiredHours = targetHours;
    const couponsToApply = [];
    // 무료 쿠폰: 시간이 큰 것 우선 (예: "1시간 무료(A)"가 "30분 무료(B)"보다 우선)
    const freeCoupon = availableCoupons
      .filter((c: any) => c.parsedFree)
      .sort((a: any, b: any) => b.parsedHours - a.parsedHours)[0];

    // 유료(할인) 쿠폰 탐색: 시간이 정확히 맞는 것(가격 최소) → 없으면 더 큰 것 중 (시간, 가격) 최소 → 없으면 null
    const findCoupon = (hours: number) => {
      if (hours <= 0) return null;
      const paid = availableCoupons.filter((c: any) => !c.parsedFree && c.normName.includes('할인'));
      const exact = paid
        .filter((c: any) => c.parsedHours === hours)
        .sort((a: any, b: any) => a.parsedPrice - b.parsedPrice)[0];
      if (exact) return exact;
      const bigger = paid
        .filter((c: any) => c.parsedHours > hours)
        .sort((a: any, b: any) => (a.parsedHours - b.parsedHours) || (a.parsedPrice - b.parsedPrice))[0];
      return bigger || null;
    };

    // === [할인권 하드코딩 및 일반 룰 조합] ===
    if (requiredHours === 5.5) {
      // 5.5시간: 1시간 30분 할인 + 4시간 할인
      const c1_5 = findCoupon(1.5);
      const c4 = findCoupon(4);
      if (c1_5 && c4) {
        couponsToApply.push(c1_5, c4);
        requiredHours = 0;
      } else {
        return NextResponse.json({ error: "[5.5시간] 조합을 위한 '1시간 30분' 또는 '4시간' 쿠폰이 없습니다." }, { status: 400 });
      }
    } 
    else if (requiredHours === 6) {
      // 6시간: 1시간 무료 + 5시간 할인
      const c5 = findCoupon(5);
      if (!hasFree1Hr && freeCoupon && c5) {
        couponsToApply.push(freeCoupon, c5);
        requiredHours = 0;
      } else if (hasFree1Hr && c5) {
        // 이미 무료 사용했으면 1시간 유료 + 5시간 유료 시도
        const c1 = findCoupon(1);
        if (c1 && c5) {
          couponsToApply.push(c1, c5);
          requiredHours = 0;
        } else {
          return NextResponse.json({ error: "[6시간] 무료권 소진 후 1시간 유료+5시간 유료 조합에 실패했습니다." }, { status: 400 });
        }
      } else {
        return NextResponse.json({ error: "[6시간] 구성을 위한 '5시간 할인' 쿠폰이 없습니다." }, { status: 400 });
      }
    }
    else if (requiredHours === 6.5) {
      // 6.5시간: 1시간 30분 할인 + 5시간 할인
      const c1_5 = findCoupon(1.5);
      const c5 = findCoupon(5);
      if (c1_5 && c5) {
        couponsToApply.push(c1_5, c5);
        requiredHours = 0;
      } else {
        return NextResponse.json({ error: "[6.5시간] 조합을 위한 '1시간 30분' 또는 '5시간' 쿠폰이 없습니다." }, { status: 400 });
      }
    }
    else if (requiredHours === 7) {
      // 7시간: 2시간 할인 + 5시간 할인
      const c2 = findCoupon(2);
      const c5 = findCoupon(5);
      if (c2 && c5) {
        couponsToApply.push(c2, c5);
        requiredHours = 0;
      } else {
        return NextResponse.json({ error: "[7시간] 하드코딩 쿠폰 조합(2h+5h)을 구성할 수 없습니다." }, { status: 400 });
      }
    }
    else if (requiredHours > 0) {
      // 1 ~ 5 시간 구간 (0.5 단위 포함)
      if (requiredHours <= 2) {
        // 30분, 1시간 유료 쿠폰이 없으므로, 2시간 이하는 "1시간 무료" 쿠폰 2장(총 2시간)으로 커버합니다.
        if (!hasFree1Hr && freeCoupon) {
          couponsToApply.push(freeCoupon, freeCoupon);
        } else if (hasFree1Hr && freeCoupon) {
          // 이미 1장을 사용한 경우 추가로 1장만 더 적용
          couponsToApply.push(freeCoupon);
        } else {
          return NextResponse.json({ error: `[${requiredHours}시간] '1시간 무료' 쿠폰을 찾을 수 없습니다.` }, { status: 400 });
        }
      } else {
        const paidHours = requiredHours - 1;
        
        if (!hasFree1Hr && freeCoupon) {
          couponsToApply.push(freeCoupon);
        }
        
        if (paidHours > 0) {
          const cPaid = findCoupon(paidHours);
          if (cPaid) {
            couponsToApply.push(cPaid);
          } else {
            if (!hasFree1Hr && !freeCoupon) {
              const cFull = findCoupon(requiredHours);
              if (cFull) {
                couponsToApply.push(cFull);
              } else {
                return NextResponse.json({ error: `[${requiredHours}시간] 단일 할인권도 찾을 수 없습니다.` }, { status: 400 });
              }
            } else {
              return NextResponse.json({ error: `[${paidHours}시간] 추가 할인권을 찾을 수 없습니다.` }, { status: 400 });
            }
          }
        }
      }
    }

    if (couponsToApply.length === 0) {
      return NextResponse.json({ 
        message: "이미 해당 시간만큼 할인이 적용되어 추가 등록이 필요하지 않습니다."
      });
    }

    // 4. 조합된 쿠폰들을 순차적으로 서버에 Save 전송
    // ATS3000-20260212 업데이트 이후 사이트의 theForm 직렬화와 동일한 필드(saveCnt, iCardType, acPlate2 포함)를
    // 전송해야 하며, 서버 응답 본문이 정확히 "true"일 때만 등록 성공이다.
    const parkEntry = detailData.parkEntry;

    for (const coupon of couponsToApply) {
      const saveParams = new URLSearchParams();
      saveParams.append('peId', parkEntry.iID);
      saveParams.append('discountType', coupon.id);
      saveParams.append('saveCnt', '1');
      saveParams.append('iCardType', parkEntry.iCardType != null ? String(parkEntry.iCardType) : '');
      saveParams.append('carNo', parkEntry.acPlate1);
      saveParams.append('acPlate2', '');
      saveParams.append('memo', '자동 모바일 등록');

      const saveRes = await fetch(`${AMANO_URL}/discount/registration/save`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'amano_http_ajax': 'true',
          'ajax': 'true',
          'Cookie': jsessionId
        },
        body: saveParams.toString()
      });

      const saveText = (await saveRes.text()).trim();
      if (saveText !== 'true') {
        return NextResponse.json({
          error: `할인권(${coupon.discount_name}) 등록이 주차 서버에서 거부되었습니다. (응답: ${saveText.slice(0, 200) || '빈 응답'})`
        }, { status: 502 });
      }

      // AMANO 서버 부하 및 동시성 락 방지를 위해 500ms 대기
      await new Promise(r => setTimeout(r, 500));
    }

    // 5. 실제 반영 여부 재조회 검증: 등록 후 parkVisitCar(할인내역)에 쿠폰이 있어야 한다.
    const verifyRes = await fetch(`${AMANO_URL}/discount/registration/getForDiscount`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'amano_http_ajax': 'true',
        'ajax': 'true',
        'Cookie': jsessionId
      },
      body: getDiscountParams.toString()
    });
    const verifyData = await verifyRes.json();
    const registeredCount = (verifyData.parkVisitCar || []).length;

    if (registeredCount < couponsToApply.length) {
      return NextResponse.json({
        error: `등록 요청은 접수됐지만 확인 결과 할인내역에 반영되지 않았습니다. (현재 등록 ${registeredCount}건)`
      }, { status: 502 });
    }

    const appliedNames = couponsToApply.map((c: any) => c.discount_name).join(' + ');

    return NextResponse.json({
      success: true,
      message: `성공! 적용된 쿠폰: ${appliedNames} (할인내역 ${registeredCount}건 확인됨)`
    });

  } catch (err: any) {
    return NextResponse.json({ error: `할인 등록 실패: ${err.message}` }, { status: 500 });
  }
}
