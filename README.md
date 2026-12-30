# Research Issue Agent

AI·뇌과학 논문에서 지금 뭐가 이슈인지, 뭘 먼저 읽을지 정리해 주는 도구입니다. 내 컴퓨터에서 돌아갑니다.

![홈 화면](docs/home.png)

## 기능

- 최근 30일 이슈 순위
- 내 키워드 논문을 읽을 순서대로 정리
- 주간 브리핑
- 논문의 기여와 새로운 점 분석
- 학회·저널별 트렌드

## 실행

Node 24 이상과 [Ollama](https://ollama.com) 모델이 필요합니다.

```
npm install
npm start
```

http://localhost:5177 을 열면 됩니다. 처음에는 논문을 받느라 몇 분 걸립니다.

Claude API를 쓰려면 `.env`에 `ANTHROPIC_API_KEY`를 넣고 설정에서 바꿉니다.
