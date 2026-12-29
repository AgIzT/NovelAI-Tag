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
echo 只读取本地法典，使用独立的临时 Chrome，不访问生产服务。
if /i "%~2"=="--weak" goto weak
if /i "%~2"=="--compare" goto compare
if /i "%~1"=="--no-pause" goto standard
echo 1. 标准回归，低速 CPU 与弱网各三轮，沿用原基线
echo 2. 弱网专项，首开、中文搜索和断网恢复，各一轮
echo 3. 弱网对照，和本机已有的 origin/main 交替三轮，约需一小时
choice /c 123 /n /t 10 /d 1 /m "选择 1 / 2 / 3 ，10 秒后默认标准回归 "
if errorlevel 4 goto finish
if errorlevel 3 goto compare
if errorlevel 2 goto weak
:standard
echo 手机性能回归  /  低速 CPU 与弱网各测三轮，约需几分钟。请尽量保持电脑空闲。
if exist "output\performance-lab\baseline.json" (
  call %PERF_PY% -B -X utf8 tools\verify_performance.py
) else (
  echo 首次运行会记录本机基线，下次运行才比较回退。
  call %PERF_PY% -B -X utf8 tools\verify_performance.py --create-baseline
)
set "PERF_RC=%ERRORLEVEL%"
if "%PERF_RC%"=="1" echo 首屏预算超出硬上限或发现性能回退，请查看上方指标与报告。
if "%PERF_RC%"=="2" echo 本次检查未完成。若本地打包过期，请运行 node admin-ui/build-site.mjs。
goto finish
:weak
call %PERF_PY% -B -X utf8 tools\verify_weak_network.py
goto weak_result
:compare
call %PERF_PY% -B -X utf8 tools\verify_weak_network.py --runs 3 --before origin/main
:weak_result
set "PERF_RC=%ERRORLEVEL%"
if "%PERF_RC%"=="1" echo 首屏预算超出硬上限、检索不完整或性能回退，请查看专项报告。
if "%PERF_RC%"=="2" echo 本次专项未完成，请检查上方提示、Node、Python cryptography 和主站构建。
:finish
if not "%~1"=="--no-pause" pause
chcp 936 >nul
endlocal & exit /b %PERF_RC%
