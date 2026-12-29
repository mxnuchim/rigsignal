.PHONY: build up down test test-integration score load report dashboards

build:
	go build -o bin/ ./cmd/...

up:
	docker compose up --build -d --wait

down:
	docker compose down

test: build
	go vet ./... && go test -race ./...
	cd detector && uv run pytest -q

# Breaks the pipeline in isolated stacks, two at a time. About 3 minutes.
test-integration:
	docker compose build -q
	go test -tags integration -count=1 -parallel 2 -timeout 15m -v ./test/integration

# Tunes on some seeds, scores on others.
score: build
	cd detector && OPENBLAS_NUM_THREADS=1 uv run python -m rigdetect.scoring --workers 6

# WARNING: deletes the data in the local stack. Levels run one at a time.
load:
	docker compose build -q
	python3 test/load/run.py 1 10 50 --soak 300

report:
	python3 results/report.py

dashboards:
	python3 deploy/grafana/build.py
