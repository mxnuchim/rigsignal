.PHONY: build up demo down test test-web test-integration score load report dashboards recording

build:
	go build -o bin/ ./cmd/...

up:
	docker compose up --build -d --wait

# The product demo: a simulated week of history, then the same week carries on live.
# Needs an empty database. Quick extra faults keep the live part interesting.
demo:
	docker compose build -q
	docker compose run --rm history
	SEED=60 SECONDS_TO_RUN=691200 SKIP=604800 FAULTS_PER_KIND=1 FAULT_SPEED=1 EXTRA_PER_KIND=30 docker compose up -d --wait

down:
	docker compose down

test: build
	go vet ./... && go test -race ./...
	cd detector && uv run pytest -q

# Unit, browser and accessibility tests on the recorded build. With `make demo` running,
# `npx playwright test --project=live` in web/ also checks the app against the database.
test-web:
	cd web && npm ci && npm test && npm run build:recorded && npx playwright test --project=recorded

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

# Saves the loaded week for the hosted demo. Run after `docker compose run --rm history`, before live data.
recording:
	go run ./cmd/record
