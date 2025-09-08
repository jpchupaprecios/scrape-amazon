<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Run the migrations.
     */
    public function up(): void
    {
        Schema::create('product_pdp_features', function (Blueprint $table) {
            $table->id();

            $table->foreignId('product_pdp_id')
                ->constrained('product_pdp')
                ->cascadeOnDelete();

            $table->string('name', 255);
            $table->longText('value');

            $table->unique(['product_pdp_id', 'name']);

            $table->timestamps();
        });
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        Schema::dropIfExists('product_pdp_features');
    }
};
