# Research Issue Agent

**논문을 다 읽을 수는 없으니, 지금 무엇이 이슈인지와 내가 먼저 읽을 것부터.**

AI·뇌과학 논문의 흐름을 모아 한국어로 정리해 주는, 내 컴퓨터에서 돌아가는 연구 도우미입니다. 무료 로컬 모델(Ollama)로 바로 쓸 수 있습니다.

![홈 화면: 최근 30일 이슈 순위와 주별 비중](docs/home.png)

## 이런 게 궁금할 때

| 궁금한 것 | 여기서 보세요 | 보여주는 것 |
|---|---|---|
| 요즘 뭐가 뜨지? | **지금 이슈** | Hugging Face 추천이 몰린 주제 순위, 커지는 정도, 대표 논문의 한 일과 결과 |
| 오늘 뭐부터 읽지? | **내 키워드** | 내 키워드 논문의 읽을 순서와 그 이유 |
| 이번 주에 놓친 건? | **주간 브리핑** | 논문마다 두 줄 정리, 늘어난 주제, 이어서 해 볼 연구 |
| 이 논문의 새로운 점은? | **논문 분석** | 기여, 근거가 되는 결과 문장, 가장 가까운 앞선 연구 |
| 학회는 어디로 가고 있지? | **트렌드** | 17개 학회와 뇌과학·BCI 저널 10종에서 커지고 줄어드는 주제 |
| 내 아이디어, 이미 있나? | **서재** | 비슷한 논문과 겹치는 점·다른 점, 비교표, 아이디어 노트 |

## 3분 만에 시작하기

**필요한 것:** [Node.js 24 이상](https://nodejs.org), [Ollama](https://ollama.com)와 모델 하나(한국어 정리에 씁니다)

```bash
git clone https://github.com/Myeongjuuu/Research-Trend-Agent.git
cd Research-Trend-Agent
npm install
npm start
```

브라우저에서 **http://localhost:5177** 을 열면 됩니다. Windows에서는 `start.cmd`를 더블클릭해도 됩니다.

1. **처음 켜면** 학회 논문을 받느라 몇 분 걸립니다. 저장 공간이 약 1GB 필요합니다.
2. **내 키워드**에서 관심 분야를 영어로 추가하세요. 예: `brain-computer interface`
3. 켜 두면 **6시간마다** 새 논문을 찾아 옵니다.

## 요약 엔진

화면 오른쪽 위 설정에서 고릅니다.

| | Ollama (기본) | Claude API |
|---|---|---|
| 비용 | 무료 | 유료 |
| 읽는 범위 | 본문 일부 | 논문 전문 |
| 논문 내용이 가는 곳 | 내 컴퓨터 안 | Anthropic 서버 |

Claude API를 쓰려면 `ant auth login`으로 로그인하거나 이 폴더의 `.env`에 `ANTHROPIC_API_KEY=...`를 적습니다. ([ant CLI 설치](https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart))

## 알아두면 좋은 것

- **AI가 쓴 정리는 틀릴 수 있습니다.** 근거 논문 번호와 원문 문장을 함께 보여주니 인용 전에는 꼭 확인하세요.
- **순위는 관심의 크기이지 연구의 질이 아닙니다.**
- **키워드, 메모, 서재는 내 컴퓨터의 `data/`에만 저장됩니다.** 검색을 위해 키워드는 arXiv로 보냅니다.

<details>
<summary><b>순위와 숫자는 어떻게 계산하나요?</b></summary>

- **지금 이슈:** 최근 30일 Hugging Face Daily Papers를 묶습니다. 제목에 있거나 초록에 두 번 이상 나온 논문만 넣고, 5편 이상이면서 추천 20 이상이 3편 이상이면 이슈로 봅니다. 순위는 추천 합이며 한 논문은 100까지만 셉니다.
- **먼저 읽을 논문:** 최근 45일 논문을 키워드를 얼마나 정면으로 다루는지, 추천·★·리뷰·인용, 키워드가 겹치는지, 커지는 주제와 닿는지로 정렬합니다.
- **비중:** 제목이나 초록에 그 말이 나온 논문의 비율입니다. 글쓰기 유행의 영향도 받습니다.
- **리뷰 백분위:** 학회마다 점수 척도가 달라 같은 학회 안의 순위로 바꿨습니다(50이 보통). 점수가 공개되지 않은 학회는 인용 백분위를 씁니다.
- **집계 범위:** ICLR은 탈락·철회를 포함한 제출 논문 전체, 나머지 학회는 채택된 본회의 논문만 셉니다. KDD·WWW·SIGGRAPH는 초록 자료가 없어 뺐습니다.
- **뇌과학 저널:** PubMed의 10종을 "뇌과학"과 "뇌영상·BCI"로 묶고, 같은 저널·같은 해 안에서 인용 순위를 매깁니다.
- **논문 분석:** "함께 다룬 앞선 논문 없음"은 제목과 초록에서 센 결과라, 새로운 연구라는 확인은 아닙니다.

</details>

<details>
<summary><b>코드 구조</b></summary>

| 위치 | 하는 일 |
|---|---|
| `server.mjs` | 서버와 API |
| `public/` | 화면 |
| `lib/conferences.mjs` · `journals.mjs` · `feeds.mjs` | 학회, 저널, arXiv·Hugging Face 수집 |
| `lib/topics.mjs` · `trends.mjs` · `issues.mjs` | 주제 추출, 연도 비교, 이슈 묶기 |
| `lib/briefs.mjs` · `weekly.mjs` · `summarize.mjs` | 주제 해설, 주간 브리핑, 요약 |
| `lib/analyze.mjs` · `ideacheck.mjs` · `focus.mjs` | 논문 분석, 아이디어 점검, 읽을 순서 |

테스트는 `npm test`로 실행합니다.

</details>

## 자료 출처

- 학회 논문과 리뷰 점수: [Paper Copilot paperlists](https://huggingface.co/datasets/papercopilot/paperlists). 라이선스가 명시되어 있지 않으니 받은 데이터(`data/`)를 다시 배포하지 마세요.
- 뇌과학 저널: PubMed, 인용 수는 NIH iCite
- 새 논문과 전문: arXiv
- 커뮤니티 추천 수: Hugging Face Daily Papers
