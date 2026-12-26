"use client";

// Граница ошибок страницы. Без неё любое исключение при отрисовке гасило всё
// приложение до белого экрана, и так продолжалось при каждом открытии, если
// причина лежала в памяти устройства (как было с памятью формы после перевода).
// Данные здесь не трогаем: сбрасываем только память формы, она не синхронизируется.
export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  function resetFormMemory() {
    try {
      window.localStorage.removeItem("finance-last-add-v1");
    } catch {
      // приватный режим — нечего сбрасывать
    }
    window.location.reload();
  }

  return (
    <div className="mx-auto flex min-h-[70vh] max-w-md flex-col justify-center gap-4 px-6">
      <div className="font-display text-[34px] font-extrabold leading-none tracking-[-0.03em]">Что-то пошло не так</div>
      <p className="text-[15px] text-dim">
        Экран не смог открыться. Ваши операции и счета на месте, они хранятся
        отдельно и не пострадали.
      </p>
      {error?.message && (
        <p className="break-words text-[13px] text-dim">{error.message}</p>
      )}
      <div className="flex w-full flex-col gap-2">
        <button
          type="button"
          onClick={reset}
          className="k k--i btn-primary w-full min-h-[52px] text-[16px]"
        >
          Попробовать снова
        </button>
        <button
          type="button"
          onClick={resetFormMemory}
          className="k btn-quiet w-full min-h-[52px] text-[16px]"
        >
          Сбросить память формы и перезагрузить
        </button>
      </div>
    </div>
  );
}
