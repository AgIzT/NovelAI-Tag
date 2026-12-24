@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0.."
set "PERF_RC=2"
set "PERF_PY="
if defined PYTHON_EXE if exist "%PYTHON_EXE%" set PERF_PY="%PYTHON_EXE%"
if not defined PERF_PY (
  py -3 -c "import sys" >nul 2>nul
  if not errorlevel 1 set "PERF_PY=py -3"
)
if not defined PERF_PY (
  python -c "import sys" >nul 2>nul
  if not errorlevel 1 set "PERF_PY=python"
)
if not defined PERF_PY (
  echo BLOCKED: Python 3 was not found. Set PYTHON_EXE or install Python.
  goto finish
)
echo 手机性能回归  /  低速 CPU 与弱网各测三轮，约需几分钟。请尽量保持电脑空闲。
echo 只读取本地法典，使用独立的临时 Chrome，不访问生产服务。
if exist "output\performance-lab\baseline.json" (
  call %PERF_PY% -B -X utf8 tools\verify_performance.py
) else (
  echo 首次运行会记录本机基线，下次运行才比较回退。
  call %PERF_PY% -B -X utf8 tools\verify_performance.py --create-baseline
)
set "PERF_RC=%ERRORLEVEL%"
if "%PERF_RC%"=="1" echo 发现回退，请在相同环境复测，查看上方列出的指标。
if "%PERF_RC%"=="2" echo 本次检查未完成。若本地打包过期，请运行 node admin-ui/build-site.mjs。
:finish
if not "%~1"=="--no-pause" pause
chcp 936 >nul
endlocal & exit /b %PERF_RC%
