import { NextResponse } from 'next/server';

// 지정차량(VIP) 목록 - Upstash Redis(Vercel Storage)에 저장되어 모든 기기에서 공유됨
const KEY = 'vipCars';

async function redis(cmd: string[]): Promise<string | null> {
  const url = process.env.KV_REST_API_URL;
  const token = process.env.KV_REST_API_TOKEN;
  if (!url || !token) {
    throw new Error('저장소 환경변수(KV_REST_API_URL/KV_REST_API_TOKEN)가 설정되지 않았습니다.');
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
    cache: 'no-store',
  });
  const data = await res.json();
  if (!res.ok || data.error) {
    throw new Error(`저장소 오류: ${data.error || res.status}`);
  }
  return data.result ?? null;
}

async function readList(): Promise<string[]> {
  const raw = await redis(['GET', KEY]);
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

async function writeList(list: string[]): Promise<void> {
  await redis(['SET', KEY, JSON.stringify(list)]);
}

function isValidPin(pin: unknown): boolean {
  const adminPin = process.env.ADMIN_PIN;
  return !!adminPin && pin === adminPin;
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const action = body?.action as string;

    // 메인 화면용: 해당 차량의 지정 여부만 반환 (목록 자체는 노출하지 않음)
    // 목록에는 전체 번호판("12가3456") 또는 뒷번호 4자리("3456")로 등록될 수 있음
    if (action === 'check') {
      const carNo = String(body.carNo || '').replace(/\s/g, '');
      if (!carNo) return NextResponse.json({ vip: false });
      const list = await readList();
      const vip = list.some((e) => {
        const entry = String(e).replace(/\s/g, '');
        if (entry.length < 4) return false;
        return carNo === entry || carNo.endsWith(entry);
      });
      return NextResponse.json({ vip });
    }

    // 이하 관리 기능은 관리자 PIN 필요
    if (!isValidPin(body?.pin)) {
      return NextResponse.json({ error: '관리자 인증이 필요합니다.' }, { status: 401 });
    }

    if (action === 'list') {
      return NextResponse.json({ cars: await readList() });
    }

    if (action === 'add') {
      const carNo = String(body.carNo || '').replace(/\s/g, '');
      // 전체 차량번호만 허용 (예: 12가3456, 123가4567, 서울12가3456)
      if (!/^([가-힣]{2})?\d{2,3}[가-힣]\d{4}$/.test(carNo)) {
        return NextResponse.json({ error: '전체 차량번호를 입력해주세요. (예: 12가3456)' }, { status: 400 });
      }
      const list = await readList();
      if (!list.includes(carNo)) {
        list.push(carNo);
        await writeList(list);
      }
      return NextResponse.json({ cars: list });
    }

    if (action === 'remove') {
      const carNo = String(body.carNo || '');
      const list = (await readList()).filter((c) => c !== carNo);
      await writeList(list);
      return NextResponse.json({ cars: list });
    }

    // 기존 기기(localStorage) 목록을 서버로 한 번에 이관 (합집합)
    if (action === 'merge') {
      const incoming: string[] = Array.isArray(body.cars)
        ? body.cars.map((c: unknown) => String(c).replace(/\s/g, '')).filter((c: string) => c.length >= 4)
        : [];
      const list = await readList();
      let changed = false;
      for (const c of incoming) {
        if (!list.includes(c)) {
          list.push(c);
          changed = true;
        }
      }
      if (changed) await writeList(list);
      return NextResponse.json({ cars: list });
    }

    return NextResponse.json({ error: '알 수 없는 요청입니다.' }, { status: 400 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : '서버 오류가 발생했습니다.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
